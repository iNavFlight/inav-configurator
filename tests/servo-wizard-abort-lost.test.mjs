#!/usr/bin/env node
/**
 * Servo wizard: "abort and restore" cut off by a lost connection at any point.
 * The page's own abortAndRestore, restoreBackupToFc, saveRun and clearRun (tabs/servoWizard.js,
 * cut out of the source: the module needs the browser) run against a simulated FC with RAM and
 * EEPROM; from the n-th request on the link is gone. The next connection then decides with
 * resumePlan: it must offer to restore (page 'interrupted'), never open the old run again as if
 * it went on, whether the FC kept its RAM or was power cycled.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as G from '../js/servoWizardGenerator.js';
import * as S from '../js/servoWizardSession.js';

const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');

function cut(start, end) {
    const from = tab.indexOf(start);
    assert.ok(from >= 0, start);
    return tab.slice(from, tab.indexOf(end, from) + end.length);
}
const SOURCE = ['async function restoreBackupToFc() {', 'async function freeServosDisarmed() {', 'async function abortAndRestore() {', 'function saveRun(phase) {', 'function clearRun() {', 'function endRun() {']
    .map((s) => cut(s, '\n}')).join('\n');

const copy = (x) => JSON.parse(JSON.stringify(x));
const SERVO = { min: 1000, max: 2000, middle: 1500, rate: 100 };
const MIXER = { platformType: 1, appliedMixerPreset: 3, hasFlaps: false };
const BACKUP = {
    mixer: MIXER, servoConfig: [SERVO, SERVO, SERVO], logicConditions: [], motorRules: [],
    servoRules: [{ target: 1, input: 0, rate: 100, speed: 0 }, { target: 2, input: 1, rate: 100, speed: 0 }],
};
const PROVISIONAL = G.provisionalMixer(3);

/*
 * A run after the boot with the provisional mixer (RAM and EEPROM hold it), on the safety page,
 * or identifying (a session drives servo 1). Every FC request from the cutAt-th on fails.
 */
function wizard({ page = 'safety', cutAt = Infinity, storeFails = false } = {}) {
    const state = { mixer: { ...MIXER, appliedMixerPreset: 9 }, rules: copy(PROVISIONAL), servo: copy(BACKUP.servoConfig) };
    if (page === 'identify') state.servo[0] = { ...SERVO, middle: 1750, rate: 0 };
    const fc = { ram: copy(state), eeprom: copy(state), requests: 0, reboots: 0, logged: [] };
    const store = { run: null };
    let pageRules = copy(fc.ram.rules);
    const request = (apply = () => {}) => {
        if (fc.requests++ >= cutAt) throw new Error('lost');
        return apply();
    };
    const W = { page, safety: {}, build: { ailerons: 1 }, backup: copy(BACKUP), provisionalSaved: true, provisionalBoot: { uptime: 30, at: 1000 },
        lcTouched: [], motorSlots: 0, outputEnabled: false, ramDirty: true,
        session: page === 'identify' ? { pending: true, restore: async () => request(() => { fc.ram.servo = copy(BACKUP.servoConfig); }) } : null };
    const FC = { MIXER_CONFIG: { ...fc.ram.mixer } };
    const noop = () => {};
    const env = {
        ...S, W, FC, store, t: (k) => k, GUI: { log: noop }, MSPCodes: { MSP2_INAV_MIXER: 'MIXER', MSP2_INAV_SERVO_MIXER: 'SMIX', MSP2_COMMON_MOTOR_MIXER: 'MMIX' },
        STORE_RUN: 'servoWizardRuns', fcKey: () => 'FC-1', takeMotorMixer: noop, requireRunProfile: async () => {}, restoresOldMotors: () => false, logError: (e) => { fc.logged.push(e.message); },
        // storeFails: the store takes the run record before the abort, then no write any more
        writePerFc: (s, key, fcState, value) => {
            if (storeFails && s.run) return false;
            s.run = copy(value);
            return true;
        },
        stopWatchdog: noop, hideView: noop, abortAsks: () => null, putServoRules: (r) => { pageRules = copy(r); },
        saveMixerConfig: async () => request(() => { fc.ram.mixer = { ...FC.MIXER_CONFIG }; }),
        sendServoRules: async () => request(() => { fc.ram.rules = copy(pageRules); }),
        writeServoConfigs: async (c) => request(() => { fc.ram.servo = copy(c); }),
        writeLogicConditionSlots: async () => request(), backupSlots: () => [], writeMotorRules: async () => request(),
        writePwmOutput: async () => request(), loadLogicConditions: async () => request(),
        mspCall: async (code) => request(() => {
            if (code === 'MIXER') Object.assign(FC.MIXER_CONFIG, fc.ram.mixer);
            if (code === 'SMIX') pageRules = copy(fc.ram.rules);
        }),
        fcIo: { readServoConfig: async () => request(() => copy(fc.ram.servo)), isArmed: async () => request(() => false) },
        releasePose: async () => {}, requirePlanned: async () => request(), // servo-wizard-profile-switch.test.mjs
        readServoRulesPlain: () => copy(pageRules), readLogicConditionsPlain: () => [], readMotorRulesPlain: () => [],
        saveToEeprom: async () => request(() => { fc.eeprom = copy(fc.ram); }),
        rebootFc: () => { fc.reboots++; fc.ram = copy(fc.eeprom); },
        isVtol: () => false,
    };
    const fns = new Function(...Object.keys(env), `${SOURCE}\nreturn { abortAndRestore, saveRun };`)(...Object.values(env));
    fns.saveRun(page);
    return { W, fc, store, abort: fns.abortAndRestore };
}

// What the next connection does: the FC with its RAM (still powered) or its EEPROM (power cycled)
function nextConnection({ fc, store }, powerCycled) {
    const on = powerCycled ? fc.eeprom : fc.ram;
    return S.resumePlan({ run: store.run, fcKey: 'FC-1', rules: on.rules, servoConfig: on.servo });
}

describe('abort and restore cut off by a lost connection', () => {
    test('not cut off: restored, saved, rebooted, no run left', async () => {
        const w = wizard();
        await w.abort();
        assert.equal(w.store.run, null);
        assert.equal(w.fc.reboots, 1);
        assert.deepEqual(w.fc.eeprom.rules, BACKUP.servoRules);
        assert.equal(nextConnection(w, true).page, null);
        assert.deepEqual(w.fc.logged, []);
    });

    test('a store that cannot write does not hold up the emergency stop: the servos are restored all the same', async () => {
        const w = wizard({ page: 'identify', storeFails: true });
        await w.abort();
        assert.deepEqual(w.fc.logged, ['servoWizardNoFcId']);
        assert.deepEqual(w.fc.ram.servo, BACKUP.servoConfig);
        assert.deepEqual(w.fc.eeprom.rules, BACKUP.servoRules);
        assert.equal(w.fc.reboots, 1);
    });

    for (const page of ['safety', 'identify']) {
        test(`${page} page: cut off at every request, the next connection offers to restore`, async () => {
            const total = wizard({ page });
            await total.abort();
            const requests = total.fc.requests;
            assert.ok(requests >= 8, `${requests} requests`);
            for (let cutAt = 0; cutAt < requests; cutAt++) {
                const w = wizard({ page, cutAt });
                await assert.rejects(w.abort(), /lost/, `cut at ${cutAt}`);
                assert.equal(w.fc.reboots, 0);
                // the old page (all checks ticked, "apply") is gone: only restore or continue
                assert.equal(w.W.page, 'interrupted', `cut at ${cutAt}: page`);
                for (const powerCycled of [false, true]) {
                    assert.equal(nextConnection(w, powerCycled).page, 'interrupted', `cut at ${cutAt}, ${powerCycled ? 'power cycled' : 'still powered'}`);
                }
                // "continue" from there writes the provisional mixer and reboots first (continuePage)
                assert.equal(w.store.run.provisionalBoot, null, `cut at ${cutAt}`);
                assert.equal(S.continuePage({ provisionalSaved: true, provisionalOnFc: true,
                    booted: S.bootedSince(w.store.run.provisionalBoot, { uptime: 1, at: 99999 }) }), 'reboot');
            }
        });
    }
});
