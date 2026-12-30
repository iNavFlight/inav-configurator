#!/usr/bin/env node
/**
 * Servo wizard: PWM output (feature PWM_OUTPUT_ENABLE) switched on from the build page.
 * The page's own functions (tabs/servoWizard.js, cut out of the source: the module needs the
 * browser) run against a simulated FC that keeps a feature mask in RAM and EEPROM.
 * Firmware facts (inav maintenance-10.x): FEATURE_PWM_OUTPUT_ENABLE = 1 << 28,
 * FEATURE_TELEMETRY = 1 << 10, FEATURE_FW_AUTOTRIM = 1U << 31 (fc/config.h:69-72);
 * MSP_SET_FEATURE replaces the whole mask (fc_msp.c:3424-3428), MSP_FEATURE reads it (:1197).
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as G from '../js/servoWizardGenerator.js';
import * as S from '../js/servoWizardSession.js';
import BitHelper from '../js/bitHelper.js';

const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');

function cut(start, end) {
    const from = tab.indexOf(start);
    assert.ok(from >= 0, start);
    return tab.slice(from, tab.indexOf(end, from) + end.length);
}
const SOURCE = [
    ...['function preflightProblems() {', 'async function writePwmOutput(', 'function toggleRow(', 'function safetyComplete() {',
        'function endStopFunctions(', 'async function restoreBackupToFc() {', 'async function freeServosDisarmed() {', 'async function abortAndRestore() {', 'async function identifyAgain() {', 'function endRun() {', 'function startBuildRun() {', 'const ACTIONS = {'].map((s) => cut(s, '\n}')),
    ...['const outputOff = ', 'const outputWanted = ', 'const outputRow = ', 'const rebootFrees = ', 'const rebootAsks = ', 'const provisionalReady = ', 'const propRow = '].map((s) => cut(s, ';\n')),
].join('\n');

const PWM = 1 << 28;
const TELEMETRY = 1 << 10;
const AUTOTRIM = 2 ** 31;
const u32 = (n) => n >>> 0;
const copy = (x) => JSON.parse(JSON.stringify(x));

/*
 * fcMode: 'ok', 'refuse' (MSP error on MSP_SET_FEATURE), 'ignore' (answers but keeps the old
 * mask), 'silent' (no answer to any feature request).
 */
function wizard({ features = TELEMETRY | AUTOTRIM, pwmOutput = false, sitl = false, fcMode = 'ok', reboot = false, vtol = false, build = { ailerons: 1 } } = {}) {
    const fc = { features: u32(features), eeprom: null, calls: [], runs: [], reboots: 0, rules: [], servo: [{ min: 1000, max: 2000, middle: 1500, rate: 100 }] };
    const gen = G.generate(build);
    const W = { build: gen.build, gen, safety: {}, page: 'build', pwmOutput, enableOutput: false, outputEnabled: false, otherRules: [], ownMotorRules: [], otherMotorRules: [],
        lcTouched: [], motorSlots: 0, provisionalSaved: false, backup: null, session: null };
    const FC = {
        FEATURES: 0,
        CONFIG: { boardIdentifier: sitl ? 'SITL' : 'SPBE' },
        MIXER_CONFIG: { platformType: 1, appliedMixerPreset: 3, hasFlaps: false },
        SERVO_CONFIG: copy(fc.servo),
        getFeatures: () => [{ name: 'TELEMETRY', bit: 10 }, { name: 'PWM_OUTPUT_ENABLE', bit: 28 }, { name: 'FW_AUTOTRIM', bit: 31 }],
        isMotorOutputEnabled() { return BitHelper.bit_check(this.FEATURES, 28); },
    };
    const MSPCodes = { MSP_FEATURE: 'MSP_FEATURE', MSP_SET_FEATURE: 'MSP_SET_FEATURE', MSP2_INAV_MIXER: 'MIXER', MSP2_INAV_SERVO_MIXER: 'SMIX' };
    const feature = (code) => code === MSPCodes.MSP_FEATURE || code === MSPCodes.MSP_SET_FEATURE;
    const noop = async () => {};
    const env = {
        ...G, ...S, W, FC, MSPCodes, BitHelper, identifyAgain: async () => {}, withFcWiring: (b) => b, fcWiring: () => null, generateForFc: G.generate, markBoot: async () => {}, isVtol: () => vtol, hasTilt: () => false, vtolPreflight: S.preflight, errorText: String,
        WIZARD_HAS_FLAPS: true, t: (k) => k, plain: (k) => k, esc: String, helpIcon: (h) => (h ? `<tip ${h}>` : ''),
        // as MSPHelper.crunch(MSP_SET_FEATURE): FC.FEATURES as U32 little endian (MSPHelper.js:2031-2035)
        mspHelper: { crunch: () => [0, 1, 2, 3].map((i) => BitHelper.specificByte(FC.FEATURES, i)) },
        mspCall: async (code, data) => {
            fc.calls.push(code);
            if (feature(code) && fcMode === 'silent') throw new Error(`No answer to ${code}`);
            if (code === MSPCodes.MSP_FEATURE) FC.FEATURES = fc.features;
            if (code === MSPCodes.MSP_SET_FEATURE) {
                if (fcMode === 'refuse') throw new Error('MSP_SET_FEATURE refused');
                if (fcMode === 'ok') fc.features = u32(data[0] | (data[1] << 8) | (data[2] << 16) | (data[3] << 24));
            }
        },
        fcIo: { isArmed: async () => false, readServoConfig: async () => copy(fc.servo) },
        saveToEeprom: async () => { fc.calls.push('EEPROM'); fc.eeprom = { features: fc.features, rules: copy(fc.rules) }; },
        saveRun: (phase) => { fc.runs.push({ phase, outputEnabled: W.outputEnabled }); },
        rebootFc: () => { fc.reboots++; },
        putServoRules: (r) => { fc.rules = copy(r); }, readServoRulesPlain: () => copy(fc.rules), readMotorRulesPlain: () => [],
        readLogicConditionsPlain: () => [], currentFcPlain: () => ({ mixer: { ...FC.MIXER_CONFIG }, servoRules: copy(fc.rules), servoConfig: copy(fc.servo), motorRules: [] }),
        motorPlanFor: () => ({ write: false, outputs: 1 }), provisionalNeeded: () => reboot,
        // the build has as many motors as the FC (servo-wizard-props-off.test.mjs)
        motorCount: () => 1, motorSlotsKnown: () => true, motorProblems: () => [], requireMotorRules: () => {}, requireRunProfile: async () => {}, readBeforeRun: noop, requirePlanned: noop, errorText: String, releasePose: noop, writeMotorRules: noop, provisionalFrees: () => null, bootedWithMore: () => false, toReboot: () => { W.page = 'reboot'; }, abortAsks: () => null, onAirplane: () => true, motorSign: () => 1, motorRulesBefore: () => [], restoresOldMotors: () => false,
        isSitl: () => sitl, problemText: (p) => p.code, readUptime: async () => 1,
        saveBuild: () => {}, clearRun: () => { fc.runs.push({ cleared: true }); }, hideView: () => {}, GUI: { log: () => {} },
        writeServoConfigs: noop, writeLogicConditionSlots: noop, backupSlots: () => [],
    };
    for (const name of ['setMixerConfigForBuild', 'saveMixerConfig', 'writeMotorRules', 'sendServoRules', 'stopWatchdog', 'loadLogicConditions']) env[name] = noop;
    const page = new Function(...Object.keys(env), `${SOURCE}\nreturn { ACTIONS, outputRow, safetyComplete, abortAndRestore, preflightProblems };`)(...Object.values(env));
    const featureWrites = () => fc.calls.filter((c) => c === MSPCodes.MSP_SET_FEATURE).length;
    return { W, FC, fc, page, featureWrites };
}

const throwsKey = async (fn, key) => assert.rejects(fn, (e) => (key instanceof RegExp ? key.test(e.message) : e.message === key));

describe('VTOL: output off', () => {
    test('no switch, the error sends to the Outputs tab, a switch set before for an airplane does nothing', () => {
        const w = wizard({ vtol: true });
        w.W.enableOutput = true;
        assert.equal(w.page.outputRow(), '');
        assert.deepEqual(w.page.preflightProblems().map((p) => [p.code, p.text]), [['PWM_OUTPUT_DISABLED', 'servoWizardVtolOutputDisabled']]);
    });
});

describe('fixed wing: output off', () => {
    test('the build page offers the Outputs tab switch, unchecked, with its label and tip', () => {
        const w = wizard();
        const row = w.page.outputRow();
        assert.match(row, /^<div class="checkbox"><input type="checkbox" class="toggle" id="servo-wizard-data-output-pwm" data-output="pwm" >/);
        assert.match(row, /<span>featurePWM_OUTPUT_ENABLE<\/span>/);
        assert.match(row, /<tip featurePWM_OUTPUT_ENABLETip>/);
    });

    test('without the switch: an error, Next refused, nothing written', async () => {
        const w = wizard();
        assert.deepEqual(w.page.preflightProblems().map((p) => p.code), ['PWM_OUTPUT_DISABLED']);
        await throwsKey(() => w.page.ACTIONS['build-next'](), 'PWM_OUTPUT_DISABLED');
        assert.equal(w.W.page, 'build');
        assert.equal(w.featureWrites(), 0);
        assert.equal(w.fc.eeprom, null);
    });

    test('switched on: no error, the reboot page follows also where the mixer needs no reboot', async () => {
        const w = wizard({ reboot: false });
        w.W.enableOutput = true;
        assert.match(w.page.outputRow(), / checked>/);
        assert.deepEqual(w.page.preflightProblems(), []);
        await w.page.ACTIONS['build-next']();
        assert.equal(w.W.page, 'reboot');
        assert.equal(w.featureWrites(), 0, 'switching alone writes nothing');
    });

    test('the provisional write waits for "propeller removed"', async () => {
        const w = wizard();
        w.W.enableOutput = true;
        await w.page.ACTIONS['build-next']();
        await throwsKey(() => w.page.ACTIONS['write-provisional'](), 'servoWizardOutputOnReboot');
        assert.equal(w.featureWrites(), 0);
        assert.equal(w.fc.eeprom, null);
        assert.equal(w.fc.reboots, 0);
    });

    test('written with the provisional mixer in one EEPROM write, other features kept, then the reboot', async () => {
        const w = wizard();
        w.W.enableOutput = true;
        await w.page.ACTIONS['build-next']();
        w.W.safety.prop = true;
        await w.page.ACTIONS['write-provisional']();
        assert.equal(w.fc.eeprom.features, u32(TELEMETRY | AUTOTRIM | PWM));
        assert.deepEqual(w.fc.eeprom.rules, G.provisionalMixer(w.W.gen.servoCount));
        assert.ok(w.fc.calls.indexOf('MSP_SET_FEATURE') < w.fc.calls.indexOf('EEPROM'));
        assert.equal(w.fc.calls.filter((c) => c === 'EEPROM').length, 1);
        // the run record knows it before the write, so an interrupted run can switch it off again
        assert.equal(w.fc.runs[0].outputEnabled, true);
        assert.equal(w.fc.reboots, 1);
    });

    for (const [fcMode, error] of [['refuse', /refused/], ['ignore', 'servoWizardOutputRefused'], ['silent', /No answer/]]) {
        test(`write ${fcMode === 'silent' ? 'not answered' : fcMode === 'refuse' ? 'refused' : 'not kept'}: an error, nothing saved, no reboot`, async () => {
            const w = wizard({ fcMode });
            w.W.enableOutput = true;
            await w.page.ACTIONS['build-next']();
            w.W.safety.prop = true;
            await throwsKey(() => w.page.ACTIONS['write-provisional'](), error);
            assert.equal(w.fc.eeprom, null);
            assert.equal(w.fc.reboots, 0);
            assert.equal(w.fc.features & PWM, 0);
            // "abort" later still knows the run may have switched it on
            assert.equal(w.W.outputEnabled, true);
        });
    }

    test('still off after the reboot: Start stays locked with every switch on', async () => {
        const w = wizard({ pwmOutput: false });
        Object.assign(w.W, { page: 'safety', safety: { prop: true, bench: true, centred: true, endstops: true } });
        assert.equal(w.page.safetyComplete(), false);
        await throwsKey(() => w.page.ACTIONS.start(), 'servoWizardOutputStillOff');
        w.W.pwmOutput = true;
        assert.equal(w.page.safetyComplete(), true);
    });
});

describe('abort and restore', () => {
    const backup = (w) => S.makeBackup({ mixer: { ...w.FC.MIXER_CONFIG }, servoRules: [], servoConfig: copy(w.fc.servo), motorRules: [] });

    test('the output the run switched on is switched off again and saved, other features kept', async () => {
        const w = wizard({ features: TELEMETRY | AUTOTRIM | PWM });
        Object.assign(w.W, { backup: backup(w), outputEnabled: true, provisionalSaved: true });
        await w.page.abortAndRestore();
        assert.equal(w.fc.eeprom.features, u32(TELEMETRY | AUTOTRIM));
        assert.equal(w.W.outputEnabled, false);
        assert.equal(w.fc.reboots, 1);
    });

    test('an output that was on before the run stays on', async () => {
        const w = wizard({ features: TELEMETRY | PWM, pwmOutput: true });
        Object.assign(w.W, { backup: backup(w), provisionalSaved: true });
        await w.page.abortAndRestore();
        assert.equal(w.featureWrites(), 0);
        assert.equal(w.fc.eeprom.features, u32(TELEMETRY | PWM));
    });

    test('switching off refused: the restore fails, the run stays for another try', async () => {
        const w = wizard({ features: TELEMETRY | PWM, fcMode: 'ignore' });
        Object.assign(w.W, { backup: backup(w), outputEnabled: true, provisionalSaved: true });
        await throwsKey(() => w.page.abortAndRestore(), 'servoWizardOutputRefused');
        assert.equal(w.fc.eeprom, null);
        assert.equal(w.W.outputEnabled, true);
        assert.ok(!w.fc.runs.some((r) => r.cleared));
    });
});

describe('output on, unknown, SITL', () => {
    for (const [name, opts] of [['on', { pwmOutput: true, features: PWM }], ['unknown (no answer to MSP_FEATURE)', { unknown: true }], ['SITL', { sitl: true }]]) {
        test(`${name}: no switch, no error, the features are never written`, async () => {
            const w = wizard({ ...opts, reboot: true });
            if (opts.unknown) w.W.pwmOutput = undefined; // as loadState() leaves it
            assert.equal(w.page.outputRow(), '');
            assert.deepEqual(w.page.preflightProblems(), []);
            await w.page.ACTIONS['build-next']();
            await w.page.ACTIONS['write-provisional']();
            assert.equal(w.featureWrites(), 0);
            assert.equal(w.fc.eeprom.features, u32(opts.features ?? TELEMETRY | AUTOTRIM));
        });
    }
});
