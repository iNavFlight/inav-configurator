#!/usr/bin/env node
/**
 * Servo wizard: the status poll (interval global_data_refresh) pauses while a session drives
 * servos, else its MSPV2_INAV_STATUS keeps the watchdog's own one out of the MSP queue and the
 * run ends with a false "No arming status". It pauses too during every other arming status read.
 * Nothing drives servos without a watchdog, also after a failed start. The page's own functions
 * (tabs/servoWizard.js, cut out of the source: the module needs the browser) run with the real
 * ServoWizardSession and the real js/intervals.js on mocked timers, against a simulated FC.
 */

import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { read, slice } from './helpers/cut.mjs';
import interval from '../js/intervals.js';
import BitHelper from '../js/bitHelper.js';
import * as S from '../js/servoWizardSession.js';

const tab = read('tabs/servoWizard.js');
const cut = (start, end) => slice(tab, start, end);
const SOURCE = [
    ...['async function guarded(fn) {', 'async function beginSession() {', 'async function endSession() {', 'function takeFinal() {', 'async function ensureSession() {', 'async function freeServosDisarmed() {', 'async function abortAndRestore() {',
        'async function undoRun() {', 'async function watchdogState(target) {', 'async function watchdogTick() {', 'function startWatchdog() {',
        'function stopWatchdog() {', 'async function withPollPaused(fn) {', 'function saveToEeprom() {', 'async function identifyAgain() {', 'function applyTuning(kind) {',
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

function wizard({ mixerProblems = [] } = {}) {
    // lost(i, cfg): this servo write gets no answer; slow: ms the FC takes for a status, restore or
    // save request. A status read that a poll runs into gets no answer (as on a loaded MSP queue)
    const fc = { servo: Array.from({ length: 4 }, () => ({ ...SERVO })), armed: false, answers: true, writes: true, polls: 0, reads: 0, tuning: null,
        lost: () => false, slow: 0, saves: 0, finalWrites: 0, otherProfile: false, manual: [], saveError: null, restoreError: null, storeError: null };
    const answered = () => (fc.slow ? new Promise((resolve) => { setTimeout(resolve, fc.slow); }) : Promise.resolve());
    interval.add(POLL, () => { fc.polls++; }, 300);
    const W = { page: 'safety', busy: false, working: false, error: null, session: null, pose: null, watchdog: null, pollPaused: false, pollHolds: 0, provisionalSaved: false, ramDirty: false, backup: { servoRules: [] },
        applied: false, rebootDue: false, build: {}, vtol: {}, gen: { servoCount: 2, surfaces: [] }, driveOffset: 100, pos: 0, lcTouched: [], motorSlots: 0, safety: {} };
    const noop = () => {};
    const none = async () => {};
    const FC = { CONFIG: { profile: 0, armingFlags: 0 } };
    const fcIo = { // isArmed: the page's own
        readServoConfig: async () => fc.servo.map((c) => ({ ...c })),
        writeServoConfig: async (i, cfg) => {
            if (!fc.writes || fc.lost(i, cfg)) throw new Error(`No answer ${i}`);
            fc.servo[i] = { ...cfg };
        },
    };
    const env = {
        ...S, W, fcIo, interval, BitHelper, FC, t: (k) => k, GUI: { log: noop }, FIRST_SERVO: 1,
        $: () => ({ toggle: noop }), logError: noop, errorText: (e) => e.message, render: noop, hideView: noop, endRun: noop, rebootFc: noop, clearRun: noop,
        saveRun: () => { if (fc.storeError) throw new Error(fc.storeError); },
        setBusy: (on) => { W.busy = on; }, isVtol: () => false, outputOff: () => false, requireMotorRules: () => {}, requireRunProfile: async () => { if (fc.otherProfile) throw new Error('other profile'); }, requireLogicConditions: noop, writeFinalToRam: async () => { fc.finalWrites++; }, releasePose: none,
        restoreBackupToFc: async () => {
            await answered();
            if (fc.restoreError) throw new Error(fc.restoreError);
        },
        manualMode: { tick: () => false, offTicks: 0, sync: async () => { fc.manual.push(W.session); }, without: (fn) => fn() }, gotoPosition: async (p) => W.session.oscillate(p),
        leavePlan: (s) => ({ hold: s.sessionActive, restoreSession: s.sessionActive, restoreBackup: false }),
        planFinal: () => ({ lc: { problems: [] }, lcWrites: [], mixer: { rules: [], servos: [], problems: mixerProblems, compensation: { kept: [], dropped: [], lost: [] } } }), problemText: (p) => p.code, motorPlanFor: () => ({ write: false, outputs: 1 }),
        readMotorRulesPlain: () => [], motorCount: () => 1, bootedWithMore: () => false, toReboot: () => { W.page = 'reboot'; }, abortAsks: () => null,
        endStopServos: () => [], hasMotorStep: () => false, runChecks: () => [], runGen: () => ({}), savedEntry: () => null,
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
return { ACTIONS, guarded, ensureSession, identifyAgain, abortAndRestore, undoRun, applyTuning, startWatchdog, stopWatchdog, withPollPaused };`)(...Object.values(env));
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
        assert.deepEqual(fc.manual, [null], 'MANUAL asked for before the session begins');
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

    test('to the check page in another mixer profile: refused, the session still runs with its watchdog', async () => {
        const { W, fc, page, identify } = wizard();
        await identify();
        fc.otherProfile = true;
        await through(page.guarded(page.ACTIONS['to-control']));
        assert.deepEqual([W.page, fc.finalWrites], ['identify', 0]);
        assert.ok(W.session.active && W.watchdog);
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

    const before = Array.from({ length: 4 }, () => SERVO);
    // the watchdog works: armed, it ends the session and restores the servos
    async function assertWatched({ W, fc }) {
        assert.ok(W.session.active);
        assert.notDeepEqual(fc.servo, before);
        fc.armed = true;
        await pass(700);
        assert.equal(W.session.active, false);
        assert.deepEqual(fc.servo, before);
    }

    test('a write lost while the session begins, then "identify again": the servos move under a watchdog', async () => {
        const w = wizard();
        w.fc.lost = (i) => i === 2;
        await w.identify();
        w.fc.lost = () => false;
        await w.page.guarded(w.page.identifyAgain);
        assert.equal(w.W.error, null);
        await assertWatched(w);
        await assertPolling(w.fc);
    });

    test('a write lost while the session begins: the servos already at rate 0 are restored', async () => {
        const { W, fc, identify } = wizard();
        const rates = [];
        fc.lost = (i, cfg) => { rates.push([i, cfg.rate]); return i === 2 && cfg.rate === 0; };
        await identify();
        assert.equal(W.error, 'servoWizardErrorGeneric');
        assert.deepEqual(rates, [[1, 0], [2, 0], [1, 100], [2, 100]]);
        assert.deepEqual(fc.servo, before);
        assert.equal(W.session.active, false);
        assert.equal(W.session.pending, false);
        await assertPolling(fc);
    });

    test('the restore after it is lost too: the session is pending, "identify again" restores first and drives nothing until then', async () => {
        const w = wizard();
        const { W, fc, page } = w;
        fc.lost = (i, cfg) => i === 2 || cfg.rate !== 0;
        // the error of the start, not of the restore (that one fails at servo 1)
        await assert.rejects(page.ensureSession(), /No answer 2/);
        assert.equal(fc.servo[1].rate, 0);
        assert.equal(W.session.active, false);
        assert.ok(W.session.pending);
        const stuck = fc.servo.map((c) => ({ ...c }));
        await page.guarded(page.identifyAgain);
        assert.equal(W.error, 'servoWizardErrorGeneric');
        await pass(1000);
        assert.deepEqual(fc.servo, stuck);
        await assertPolling(fc);
        fc.lost = () => false;
        await page.guarded(page.identifyAgain);
        assert.equal(W.error, null);
        // the snapshot is the config before the first try, not the driving state
        assert.equal(W.session.snapshot[1].rate, 100);
        await assertWatched(w);
    });

    test('the run record cannot be stored: the session just begun ends, its servos are restored', async () => {
        const { W, fc, identify } = wizard();
        fc.storeError = 'store';
        await identify();
        assert.equal(W.error, 'servoWizardErrorGeneric');
        assert.equal(W.page, 'safety');
        assert.equal(W.session, null);
        assert.equal(W.watchdog, null);
        assert.deepEqual(fc.servo, before);
        await assertPolling(fc);
    });

    test('a session without a running watchdog is not gone on with: restored, a new one begins', async () => {
        const w = wizard();
        await w.identify();
        const old = w.W.session;
        w.page.stopWatchdog();
        await through(w.page.guarded(w.page.identifyAgain));
        assert.notEqual(w.W.session, old);
        assert.ok(old.restored);
        await assertWatched(w);
    });

    test('a session replaced but refused while armed: the poll goes on, page and assignment stay', async () => {
        const { W, fc, page, identify } = wizard();
        await identify();
        await through(W.session.restore());
        W.session = null;
        W.page = 'control';
        W.assignment = [{ surface: 'elevator' }];
        fc.armed = true;
        await page.guarded(page.identifyAgain);
        assert.equal(W.error, 'servoWizardErrorGeneric');
        assert.deepEqual([W.page, W.assignment], ['control', [{ surface: 'elevator' }]]);
        await assertPolling(fc);
    });

    test('an error in the final mixer: nothing is written, the page stays, the servos are restored', async () => {
        const { W, fc, page, identify } = wizard({ mixerProblems: [{ code: 'X', severity: 'error' }] });
        await identify();
        await through(page.guarded(page.ACTIONS['to-control']));
        assert.equal(W.error, 'servoWizardErrorGeneric');
        assert.equal(W.page, 'identify');
        assert.deepEqual([fc.finalWrites, W.mixer], [0, undefined]);
        assert.deepEqual(fc.servo, before);
        await assertPolling(fc);
    });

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
        await pass(1650); // arming status, restore, arming status again and EEPROM write take 400 ms each
        await abort;
        assert.equal(W.error, null);
        assert.equal(fc.saves, 1);
        await assertPolling(fc);
    });

    for (const [name, change, ms] of [
        ['restore', (fc) => { fc.restoreError = 'mismatch'; }, 900],
        ['arming status', (fc) => { fc.answers = false; }, 900],
        ['EEPROM write', (fc) => { fc.saveError = 'refused'; }, 1700],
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
