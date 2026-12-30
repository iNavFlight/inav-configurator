#!/usr/bin/env node
/**
 * Servo wizard: the status poll (interval global_data_refresh) pauses while a session drives
 * servos, else its MSPV2_INAV_STATUS keeps the watchdog's own one out of the MSP queue and the
 * run ends with a false "No arming status". It pauses too during every other arming status read.
 * The page's own functions (tabs/servoWizard.js, cut out of the source: the module needs the
 * browser) run with the real ServoWizardSession and the real js/intervals.js on mocked timers,
 * against a simulated FC.
 */

import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import interval from '../js/intervals.js';
import BitHelper from '../js/bitHelper.js';
import * as S from '../js/servoWizardSession.js';

const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');

function cut(start, end = '\n}') {
    const from = tab.indexOf(start);
    assert.ok(from >= 0, start);
    return tab.slice(from, tab.indexOf(end, from) + end.length);
}
const SOURCE = [
    ...['async function guarded(fn) {', 'async function beginSession() {', 'async function ensureSession() {', 'async function abortAndRestore() {',
        'async function undoRun() {', 'async function watchdogState(target) {', 'async function watchdogTick() {', 'function startWatchdog() {',
        'function stopWatchdog() {', 'async function withPollPaused(fn) {', 'function saveToEeprom() {', 'function applyTuning(kind) {',
        'function leaveState() {'].map((s) => cut(s)),
    cut('const POSE_WATCHDOG_ERROR', ';'), cut('const SESSION_WATCHDOG_ERROR', ';'), cut('const pollRun = ', ';'), cut('const ARMED_BIT = ', ';'),
    `Object.assign(fcIo, { ${cut('    isArmed: () => withPollPaused(', '\n    }),')} });`,
].join('\n') + `\nconst ACTIONS = {\n${["    'to-control': async () => {", '    start: async () => {'].map((s) => cut(s, '\n    },')).join('\n')}
${cut('    abort: async () => {', '},')}\n};`;

const POLL = 'global_data_refresh';
const SERVO = { min: 1000, max: 2000, middle: 1500, rate: 100 };
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };
// step by step, so that what a timer started can answer in between
const pass = async (ms) => { for (let t = 0; t < ms; t += 50) { mock.timers.tick(50); await flush(); } };
// An action that waits for the swing under way (a sleep of 60 ms) to end
const through = async (action) => { await pass(100); return action; };

function wizard() {
    // slow: ms the FC takes for a status, restore or
    // save request. A status read that a poll runs into gets no answer (as on a loaded MSP queue)
    const fc = { servo: Array.from({ length: 4 }, () => ({ ...SERVO })), armed: false, answers: true, writes: true, polls: 0, reads: 0, tuning: null,
        slow: 0, saves: 0, saveError: null, restoreError: null };
    const answered = () => (fc.slow ? new Promise((resolve) => { setTimeout(resolve, fc.slow); }) : Promise.resolve());
    interval.add(POLL, () => { fc.polls++; }, 300);
    const W = { page: 'safety', busy: false, working: false, error: null, session: null, pose: null, watchdog: null, pollPaused: false, pollHolds: 0, provisionalSaved: false, ramDirty: false,
        applied: false, rebootDue: false, gen: { servoCount: 2, surfaces: [] }, driveOffset: 100, pos: 0, lcTouched: [], motorSlots: 0 };
    const noop = () => {};
    const none = async () => {};
    const FC = { CONFIG: { profile: 0, armingFlags: 0 } };
    const fcIo = { // isArmed: the page's own
        readServoConfig: async () => fc.servo.map((c) => ({ ...c })),
        writeServoConfig: async (i, cfg) => {
            if (!fc.writes) throw new Error(`No answer ${i}`);
            fc.servo[i] = { ...cfg };
        },
    };
    const env = {
        ...S, W, fcIo, interval, BitHelper, FC, t: (k) => k, GUI: { log: noop }, FIRST_SERVO: 1,
        $: () => ({ toggle: noop }), logError: noop, errorText: (e) => e.message, render: noop, hideView: noop, rebootFc: noop, clearRun: noop,
        saveRun: noop,
        setBusy: (on) => { W.busy = on; }, outputOff: () => false, requireLogicConditions: noop, writeFinalToRam: none, releasePose: none,
        restoreBackupToFc: async () => {
            await answered();
            if (fc.restoreError) throw new Error(fc.restoreError);
        },
        manualMode: { tick: () => false, offTicks: 0, sync: none, without: (fn) => fn() }, gotoPosition: async (p) => W.session.oscillate(p),
        leavePlan: (s) => ({ hold: s.sessionActive, restoreSession: s.sessionActive, restoreBackup: false }),
        planFinal: () => ({ lc: { problems: [] }, lcWrites: [], mixer: { rules: [], servos: [] } }), motorPlanFor: () => ({ write: false }),
        endStopServos: () => [], runChecks: () => [], runGen: () => ({}),
        applyFixedWingTuning: () => new Promise((resolve) => { fc.tuning = resolve; }), tuningLog: () => [], MSPCodes: { MSP_EEPROM_WRITE: 'EEPROM', MSPV2_INAV_STATUS: 'STATUS' },
        mspCall: async (code) => {
            if (code === 'STATUS') {
                fc.reads++;
                const { polls } = fc;
                await answered();
                if (!fc.answers || fc.polls !== polls) throw new Error('No answer');
                FC.CONFIG.armingFlags = fc.armed ? 1 << 2 : 0;
            }
            if (code !== 'EEPROM') return;
            await answered();
            if (fc.saveError) throw new Error(fc.saveError);
            fc.saves++;
        },
    };
    const page = new Function(...Object.keys(env), `${SOURCE}
return { ACTIONS, guarded, ensureSession, abortAndRestore, undoRun, applyTuning, startWatchdog, stopWatchdog, withPollPaused };`)(...Object.values(env));
    return { W, fc, fcIo, page, identify: () => page.guarded(page.ACTIONS.start) };
}

// The poll runs at its 300 ms again: 4 runs in 1.2 s, never doubled
async function assertPolling(fc) {
    const before = fc.polls;
    await pass(1200);
    assert.equal(fc.polls - before, 4);
}

describe('status poll while the servo wizard drives servos', () => {
    beforeEach(() => mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] }));
    afterEach(() => {
        interval.remove(POLL);
        mock.timers.reset();
    });

    test('identifying: no poll, the watchdog reads the arming status every 500 ms', async () => {
        const { W, fc, identify } = wizard();
        await assertPolling(fc);
        await identify();
        assert.equal(W.error, null);
        assert.equal(W.page, 'identify');
        const { polls, reads } = fc;
        await pass(3000);
        assert.equal(fc.polls, polls);
        assert.equal(fc.reads - reads, 6);
        assert.ok(W.session.active);
    });

    for (const [name, change, error] of [
        ['armed', (fc) => { fc.armed = true; }, 'servoWizardArmedAbort'],
        ['no answer to the watchdog', (fc) => { fc.answers = false; }, 'servoWizardStatusLost'],
        ['no answer to the restore either', (fc) => { fc.answers = false; fc.writes = false; }, 'servoWizardWatchdogFailed'],
    ]) {
        test(`${name}: stopped by the next watchdog read, the poll goes on`, async () => {
            const { W, fc, identify } = wizard();
            await identify();
            await pass(200);
            change(fc);
            // the read at 500 ms, then the write of the swing under way (every 60 ms) ends
            await pass(400);
            assert.equal(W.error, error);
            assert.equal(W.session.active, false);
            if (fc.writes) assert.deepEqual(fc.servo, Array.from({ length: 4 }, () => SERVO));
            await assertPolling(fc);
        });
    }

    test('armed before the start: nothing is written, the poll goes on', async () => {
        const { W, fc, identify } = wizard();
        fc.armed = true;
        await identify();
        assert.equal(W.error, 'servoWizardErrorGeneric');
        assert.deepEqual(fc.servo, Array.from({ length: 4 }, () => SERVO));
        await assertPolling(fc);
    });

    test('a write lost while the session begins: the poll goes on', async () => {
        const { W, fc, identify } = wizard();
        fc.writes = false;
        await identify();
        assert.equal(W.error, 'servoWizardErrorGeneric');
        await assertPolling(fc);
    });

    for (const end of ['abortAndRestore', 'undoRun', 'stopWatchdog']) {
        test(`${end}: the poll goes on`, async () => {
            const { fc, page, identify } = wizard();
            await identify();
            await pass(1000);
            await through(page[end]());
            await assertPolling(fc);
        });
    }

    test('check page: the poll runs beside the pose watchdog (it reads the MANUAL mode), identifying again pauses it', async () => {
        const { W, fc, page, identify } = wizard();
        await identify();
        await through(page.guarded(page.ACTIONS['to-control']));
        assert.equal(W.error, null);
        assert.equal(W.page, 'control');
        assert.ok(W.watchdog);
        await assertPolling(fc);
        await page.ensureSession();
        const { polls } = fc;
        await pass(1200);
        assert.equal(fc.polls, polls);
    });

    test('to the check page while armed: the session still runs, the poll stays paused until the watchdog ends it', async () => {
        const { W, fc, page, identify } = wizard();
        await identify();
        const { polls } = fc;
        fc.armed = true;
        await through(page.guarded(page.ACTIONS['to-control']));
        assert.ok(W.session.active && W.watchdog);
        assert.equal(fc.polls, polls);
        await pass(600);
        assert.equal(W.session.active, false);
        await assertPolling(fc);
    });

    test('poll added anew meanwhile (reconnect): it is not started twice, the next session pauses it', async () => {
        const { fc, page, identify } = wizard();
        await identify();
        interval.add(POLL, () => { fc.polls++; }, 300);
        page.stopWatchdog();
        await assertPolling(fc);
        await through(identify());
        const { polls } = fc;
        await pass(1200);
        assert.equal(fc.polls, polls);
    });

    test('the tab is left while the flight values are written: their own pause stays until they are through', async () => {
        const { fc, page, identify } = wizard();
        await identify();
        await through(page.guarded(page.ACTIONS['to-control']));
        page.stopWatchdog();
        const tuning = page.applyTuning(null);
        await flush();
        const { polls } = fc;
        page.stopWatchdog(); // cleanup
        await pass(1200);
        assert.equal(fc.polls, polls);
        // the EEPROM write after them belongs to it
        fc.slow = 400;
        fc.tuning({});
        await flush();
        await pass(350);
        assert.deepEqual([fc.polls, fc.saves], [polls, 0]);
        await pass(50);
        await tuning;
        assert.equal(fc.saves, 1);
        fc.polls = 0;
        await pass(300);
        assert.equal(fc.polls, 1);
    });

    /* ---- arming status reads outside a session ---- */

    // The run was stopped by its watchdog: the poll runs again, the provisional mixer is still saved
    async function stopped() {
        const w = wizard();
        await w.identify();
        w.W.provisionalSaved = true;
        w.fc.armed = true;
        await pass(700);
        w.fc.armed = false;
        await assertPolling(w.fc);
        w.fc.slow = 400;
        return w;
    }

    // the poll at 300 ms would run into every status read of 400 ms
    test('a status read from the running poll is answered, the poll goes on, also after a read without an answer', async () => {
        const { fc, fcIo } = await stopped();
        for (const armed of [false, true]) {
            fc.armed = armed;
            const read = fcIo.isArmed();
            await pass(400);
            assert.equal(await read, armed);
            await assertPolling(fc);
        }
        fc.answers = false;
        const lost = assert.rejects(fcIo.isArmed(), /No answer/);
        await pass(400);
        await lost;
        await assertPolling(fc);
    });

    test('a status read ends neither the pause of a task around it nor that of a session', async () => {
        const { fc, fcIo, page, identify } = wizard();
        await identify();
        const { polls } = fc;
        await fcIo.isArmed();
        await pass(1200);
        assert.equal(fc.polls, polls);
        let end;
        const task = page.withPollPaused(async () => {
            await fcIo.isArmed();
            page.stopWatchdog(); // nor does the end of the session
            await new Promise((resolve) => { end = resolve; });
        });
        await pass(1200);
        assert.equal(fc.polls, polls);
        end();
        await task;
        fc.polls = 0;
        await pass(1200);
        assert.ok(fc.polls >= 4);
    });

    // check page and Throws Wizard: their watchdogs read the status every 500 ms or 1 s, and
    // manualMode.tick() needs the active modes of the poll meanwhile
    for (const [baud, every] of [[115200, 300], [57600, 600], [38400, 800], [9600, 1000]]) {
        test(`status read every 500 ms, poll every ${every} ms (${baud} baud): the poll still comes through, not more often than it should`, async () => {
            const { fc, fcIo } = wizard();
            fc.slow = 250;
            interval.add(POLL, () => { fc.polls++; }, every);
            let failed = 0;
            const watch = setInterval(() => fcIo.isArmed().catch(() => { failed++; }), 500);
            await pass(5000);
            const { polls } = fc;
            await pass(12000);
            clearInterval(watch);
            assert.equal(failed, 0);
            const runs = fc.polls - polls;
            assert.ok(runs >= 10 && runs <= 12000 / every, `${runs} polls in 12 s`);
        });
    }

    test('abort on a slow link: the arming status before the EEPROM write is answered, saved', async () => {
        const { W, fc, page } = await stopped();
        const abort = page.guarded(page.ACTIONS.abort);
        await pass(1200); // restore, arming status and EEPROM write take 400 ms each
        await abort;
        assert.equal(W.error, null);
        assert.equal(fc.saves, 1);
        await assertPolling(fc);
    });

    for (const [name, change, ms] of [
        ['restore', (fc) => { fc.restoreError = 'mismatch'; }, 450],
        ['arming status', (fc) => { fc.answers = false; }, 850],
        ['EEPROM write', (fc) => { fc.saveError = 'refused'; }, 1250],
    ]) {
        test(`abort fails at the ${name}: nothing saved, the poll goes on`, async () => {
            const { W, fc, page } = await stopped();
            change(fc);
            const abort = page.guarded(page.ACTIONS.abort);
            await pass(ms);
            await abort;
            assert.equal(W.error, 'servoWizardErrorGeneric');
            assert.equal(fc.saves, 0);
            await assertPolling(fc);
        });
    }
});
