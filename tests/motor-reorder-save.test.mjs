#!/usr/bin/env node
/**
 * Saving in the motor reorder dialog: what the FC has afterwards when requests are given up, refused
 * or never answered, when it is armed or the mixer profile switched meanwhile. A quad with one motor
 * rule on two outputs can flip at take-off, so nothing but the complete new order may be saved.
 *
 * js/motorReorderOutputs.js as a whole, with the functions of tabs/servoWizard.js it uses cut out of
 * the source, over the real MSP stack (queue, retries, decoder) against a simulated FC with two mixer
 * profiles, RAM and EEPROM. Time is simulated.
 * Firmware: MSP writes go to the active profile, reads answer it first, then the other one; the
 * EEPROM write saves both and is refused while armed.
 */

import { test, describe, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { copy, cut, cutLoose, read } from './helpers/cut.mjs';
import { motorWord } from './helpers/firmwareMotor.mjs';
import { makeHarness } from './helpers/harness.mjs';
import { dataModule } from './helpers/dataModule.mjs';
import { makeMspLoader } from './helpers/mspHelperLoader.mjs';
import * as G from '../js/servoWizardGenerator.js';
import * as S from '../js/servoWizardSession.js';
import * as R from '../js/motorReorder.js';
import { getMotorPositions } from '../js/motorPositions.js';
import BitHelper from '../js/bitHelper.js';
import ServoMixerRuleCollection from '../js/servoMixerRuleCollection.js';
import interval from '../js/intervals.js';

mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.UTC(2026, 0, 1) });

const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'motor-reorder-save.test.mjs', 'motor-reorder-save-');
const servoMixRule = new URL('../js/servoMixRule.js', import.meta.url).href;
const motorMixRule = rewriteAndWrite('js/motorMixRule.js', [[/'\.\/helpers'/, `'${new URL('../js/helpers.js', import.meta.url).href}'`, './helpers']], 'motorMixRule');
const { default: MotorMixerRuleCollection } = await import(rewriteAndWrite('js/motorMixerRuleCollection.js', [[/'\.\/motorMixRule'/, `'${motorMixRule}'`, './motorMixRule']], 'motorMixerRuleCollection'));
const { mixer, PLATFORM } = await import(rewriteAndWrite('js/model.js', [[/'\.\/motorMixRule'/, `'${motorMixRule}'`, './motorMixRule'], [/'\.\/servoMixRule'/, `'${servoMixRule}'`, './servoMixRule']], 'model'));
// The real MSP stack; GUI records what the user is told
const { urls, realModuleUrl, loadMspHelper } = makeMspLoader(repoRoot, rewriteAndWrite);
const FC = globalThis.__motorReorderSaveFc = {};
const GUI = { logged: [], log(message) { GUI.logged.push(message); } };
globalThis.__motorReorderSaveGui = GUI;
const i18n = { getMessage: (key) => key };
const mspHelperUrl = loadMspHelper({ GUI: dataModule('export default globalThis.__motorReorderSaveGui;'), FC: dataModule('export default globalThis.__motorReorderSaveFc;'),
    i18n: dataModule('export default { getMessage: (key) => key };'), BitHelper: realModuleUrl('js/bitHelper.js'), MotorMixRule: motorMixRule, ServoMixRule: servoMixRule });
const [MSP, MSPCodes, mspHelper, mspQueue, mspDeduplicationQueue, CONFIGURATOR] = (await Promise.all(
    [urls.msp, urls.mspCodes, mspHelperUrl, urls.mspQueue, urls.dedup, urls.configurator].map((url) => import(url)))).map((m) => m.default);
MSP.init();
mspHelper.init();

const NAMES = Object.fromEntries(Object.entries(MSPCodes).map(([k, v]) => [v, k]));
const WRITE = 'MSP2_COMMON_SET_MOTOR_MIXER';

// Quad X as in js/model.js, by hand: throttle, roll, pitch, yaw of outputs 1 to 4; a fifth slot is unused
const [REAR_R, FRONT_R, REAR_L, FRONT_L, NONE] = [[1, -1, 1, -1], [1, -1, -1, 1], [1, 1, 1, 1], [1, 1, -1, -1], [0, 0, 0, 0]];
const OLD = [REAR_R, FRONT_R, REAR_L, FRONT_L, NONE];
// Clicked: output 1 sits front left, 2 rear right, 3 front right, 4 rear left
const CLICKS = [3, 0, 1, 2];
const NEW = [FRONT_L, REAR_R, FRONT_R, REAR_L, NONE];
const EMPTY = [NONE, NONE, NONE, NONE, NONE];
const SERVO_RULES = 2;

class SimulatedFc {
    constructor(rules = OLD, preset = 3, platform = 0) {
        this.ram = copy([rules, EMPTY]); // motor rules of both mixer profiles
        this.eeprom = copy(this.ram);
        Object.assign(this, { preset, platform, active: 0, armed: false, saves: 0, writes: 0, uptime: 100, fault: () => {} });
    }
    // payload of the answer, null: refused, undefined: none
    answer(name, d) {
        if (name === WRITE) this.writes++;
        const fault = this.fault(name, d);
        if (fault === 'silent') return undefined;
        if (fault === 'refused') return null;
        const out = [];
        const u16 = (v) => out.push(v & 0xff, (v >> 8) & 0xff);
        switch (name) {
            case 'MSPV2_INAV_STATUS':
                [0, 0, 0, 0].forEach(u16);
                return [...out, 0, this.armed ? 1 << 2 : 0, 0, 0, 0, ...new Array(8).fill(0), this.active];
            case 'MSP2_INAV_MISC2': return [this.uptime & 0xff, this.uptime >> 8, 0, 0];
            case 'MSP2_INAV_MIXER': return [0, 0, 0, this.platform, 0, this.preset, 0, OLD.length, 0, SERVO_RULES];
            case 'MSP2_INAV_SERVO_MIXER': return new Array(2 * SERVO_RULES).fill([0, 0, 0, 0, 0, 0xff]).flat();
            case 'MSP2_COMMON_MOTOR_MIXER':
                [this.ram[this.active], this.ram[1 - this.active]].flat(2).forEach((v) => u16(motorWord(v)));
                return out;
            case WRITE:
                if (fault !== 'ignored') this.ram[this.active][d[0]] = [1, 3, 5, 7].map((at) => ((d[at] | d[at + 1] << 8) - 2000) / 1000);
                return [];
            case 'MSP_EEPROM_WRITE':
                if (this.armed) return null;
                this.eeprom = copy(this.ram);
                this.saves++;
                return fault === 'answer lost' ? undefined : [];
            default: throw new Error(`simulated FC: ${name}`);
        }
    }
}

const crc = (sum, byte) => { let c = sum ^ byte; for (let i = 0; i < 8; i++) c = c & 0x80 ? ((c << 1) & 0xff) ^ 0xd5 : (c << 1) & 0xff; return c; };
function connect(fc) {
    mspQueue.savesHeld = false; // as when a link opens, also in an app started anew
    Object.assign(FC, { CONFIG: { profile: 0, battery_profile: 0, mixer_profile: 0, armingFlags: 0 }, MIXER_CONFIG: { platformType: fc.platform, appliedMixerPreset: fc.preset }, SERVO_RULES: new ServoMixerRuleCollection(), MOTOR_RULES: new MotorMixerRuleCollection() });
    CONFIGURATOR.connection = {
        getTimeout: () => 1000,
        send(buffer, sent) {
            const frame = new Uint8Array(buffer);
            const code = frame[4] | frame[5] << 8;
            const reply = fc.answer(NAMES[code], frame.slice(8, -1));
            sent({ bytesSent: buffer.byteLength });
            if (reply === undefined) return;
            const payload = reply ?? [];
            const body = [0, code & 0xff, code >> 8, payload.length, 0, ...payload];
            const bytes = Uint8Array.from([0x24, 0x58, (reply ? '>' : '!').charCodeAt(0), ...body, body.reduce(crc, 0)]);
            setTimeout(() => MSP.read({ data: bytes.buffer }), 1);
        },
    };
}

// Simulated time passes until the promise is settled; 'hangs' after two minutes
async function settled(promise) {
    let result = 'hangs';
    promise.then((r) => { result = r === undefined ? 'saved' : r; }, (e) => { result = typeof e === 'string' ? e : e.message; });
    for (let ms = 0; ms < 120_000 && result === 'hangs'; ms += 10) {
        mock.timers.tick(10);
        await new Promise(setImmediate);
    }
    return result;
}

// Functions of tabs/servoWizard.js; what a test does not give throws when it is used
const wizard = read('tabs/servoWizard.js');
const partOf = (start, end) => { const i = wizard.indexOf(`\n${start}`); assert.ok(i >= 0, start); return wizard.slice(i, wizard.indexOf(end, i) + end.length); };
const WIZARD = [...['function withTimeout(', 'async function mspCall(', 'function readMotorRulesPlain(', 'function takeMotorMixer(', 'function writeMotorRule(', 'async function writeMotorRules(', 'function motorPlanWrites(', 'async function readUptime(',
    'async function readProfiles(', 'async function readBesidePage(', 'async function withPollPaused(', 'async function mixedLeft(', 'function writing('].map((s) => partOf(s, '\n}')),
partOf('const fcIo = {', '\n};'), ...['const plainMotorRule = ', 'const pollRun = ', 'const errorText = ', 'const ARMED_BIT = ', 'const MSP_TIMEOUT_MS = '].map((s) => partOf(s, ';'))].join('\n');
const names = ['fcIo', 'motorPlanWrites', 'mspCall', 'readBesidePage', 'readMotorRulesPlain', 'writeMotorRules', 'writing'];
const alerts = [];
const W = { pollHolds: 0, pollPaused: false, mixerProfile: null };
const stored = {};
const store = { get: (key, none) => copy(stored[key] ?? none), set: (key, value) => { stored[key] = copy(value); } };
const heldSaves = new Function('FC', 'MSP', 'MSPCodes', 'mspQueue', 'store', 'GUI', 'i18n', `${read('js/heldSaves.js').replace(/^import .*$/gm, '').replaceAll('export ', '')}; return { holdSaves, releaseSaves, checkHeldSaves, mustWaitForSaves };`)(FC, MSP, MSPCodes, mspQueue, store, GUI, i18n);
const wizardFunctions = new Function('env', `with (env) { ${WIZARD}; return { ${names} }; }`)({ ...G, ...S, W, FC, MSP, MSPCodes, ...heldSaves, GUI, BitHelper, interval, throwsBefore: null, ServoMixerRuleCollection, MotorMixerRuleCollection,
    dialog: { alert: async (text) => { alerts.push(text); } }, t: (k) => k });

const source = read('js/motorReorderOutputs.js').replace(/^import [\s\S]*?;$/gm, '').replace(/^export default /m, 'return ');
// The Outputs tab with its button clicked: { save(clicks), close(), outputs }
function dialogOn(fc, vtolSave = null) {
    let opened = null;
    let open = true;
    let click;
    const el = new Proxy({}, { get: (_, k) => (k === 'on' ? (event, fn) => { click = fn; } : k === 'hasClass' ? () => false : k === 'attr' ? () => '' : () => el) });
    const outputs = new Function('env', `with (env) { ${source.replace("'use strict';", '')} }`)({ ...R, ...S, ...wizardFunctions, ...heldSaves, MSP, MSPCodes, mspHelper, GUI, FC, i18n, mixer, PLATFORM, getMotorPositions, $: () => el,
        motorReorderDialog: { firmwareSupport: () => true, open: (what) => { opened = what; return true; }, cleanup: () => { open = false; } }, vtolReorderAvailability: () => (vtolSave ? { available: true } : assert.fail('no VTOL')), vtolReorderSource: () => ({ save: vtolSave }) });
    outputs.init({ isArmed: () => false, motorDirectionInverted: () => 0 });
    click.call({}, { preventDefault() {} });
    assert.ok(opened, 'the dialog opens');
    return { outputs, reopen: () => { opened = null; click.call({}, { preventDefault() {} }); return !!opened; }, close: () => { open = false; }, start: (clicks) => opened.save(clicks, () => open), save: (clicks) => settled(opened.save(clicks, () => open)) };
}

async function opened(...args) {
    const fc = new SimulatedFc(...args);
    connect(fc);
    // as the tab loads them
    assert.equal(await settled(new Promise((done) => { mspHelper.loadMixerConfig(() => mspHelper.loadMotorMixRules(() => done())); })), 'saved');
    return { fc, ...dialogOn(fc) };
}

// fault at the nth motor rule write only
const atWrite = (fc, nth, fault) => { fc.fault = (name) => (name === WRITE && fc.writes === nth ? fault() : undefined); };
const unsaved = (fc) => assert.deepEqual([fc.saves, fc.eeprom], [0, [OLD, EMPTY]], 'nothing saved');
const POWER_OFF = 'motorReorderPowerOff';
const RESTORED = 'motorReorderRestored';
const takenBack = (fc) => { unsaved(fc); assert.deepEqual(fc.ram, [OLD, EMPTY], 'the old rules are back'); assert.deepEqual(alerts, []); };
const toldPowerOff = (fc) => { unsaved(fc); assert.deepEqual(alerts, [POWER_OFF], 'also outside the dialog'); };

// as GUI.tab_switch_cleanup and a disconnect do
function dropRequests() {
    MSP.callbacks_cleanup();
    mspQueue.flush();
    mspQueue.freeHardLock();
    mspQueue.freeSoftLock();
    mspDeduplicationQueue.flush();
}

beforeEach(() => {
    alerts.length = 0;
    GUI.logged.length = 0;
    Object.assign(GUI, { PROFILES_CHANGED: { CONTROL: 1, BATTERY: 2, MIXER: 4 }, updateStatusBar() {}, profile_change_held: false, updateProfileChange(refresh) { if (refresh && !GUI.profile_change_held) alerts.push('tab reloads'); } });
    mspQueue.unlock();
    delete stored.savesHeld;
    dropRequests();
});

describe('saving the motor order of a multirotor', () => {
    test('all goes well: the new order is saved, the other profile stays', async () => {
        const { fc, save } = await opened();
        assert.equal(await save(CLICKS), 'saved');
        assert.deepEqual([fc.saves, fc.eeprom], [1, [NEW, EMPTY]]);
        assert.deepEqual(GUI.logged, ['configurationEepromSaved']);
    });

    test('a tricopter: rules the FC rounds are the same rules', async () => {
        const [rear, right, left] = [[1, 0, 1.333333, 0], [1, -1, -0.666667, 0], [1, 1, -0.666667, 0]];
        const preset = mixer.getList().find((m) => m.image === 'tri');
        const { fc, save } = await opened([rear, right, left, NONE, NONE], preset.id, PLATFORM.TRICOPTER);
        assert.equal(await save([1, 2, 0]), 'saved');
        assert.deepEqual(fc.eeprom[0].map((r) => r.map((v) => +v.toFixed(2))), [[1, -1, -0.67, 0], [1, 1, -0.67, 0], [1, 0, 1.33, 0], NONE, NONE]);
    });

    test('a write that is given up: the old rules are back', async () => {
        const { fc, save } = await opened();
        // the queue takes nothing for 4 s: _enqueue gives up after 3.75 s
        atWrite(fc, 1, () => { mspQueue.lock(); setTimeout(() => mspQueue.unlock(), 4000); });
        assert.equal(await save(CLICKS), RESTORED);
        takenBack(fc);
    });

    test('a write the FC refuses: the old rules are back', async () => {
        const { fc, save } = await opened();
        atWrite(fc, 2, () => 'refused');
        assert.equal(await save(CLICKS), RESTORED);
        takenBack(fc);
    });

    test('the text of it speaks of the motor rules, not of two mixer profiles the FC may not use', async () => {
        const { fc, save } = await opened();
        atWrite(fc, 2, () => 'refused');
        const { message } = JSON.parse(read('locale/en/messages.json'))[await save(CLICKS)];
        assert.doesNotMatch(message, /profile/i);
    });

    test('a write without any answer, all retries too: the old rules are back', async () => {
        const { fc, save } = await opened();
        fc.fault = (name) => (name === WRITE && fc.writes >= 2 && fc.writes <= 7 ? 'silent' : undefined);
        assert.equal(await save(CLICKS), RESTORED);
        takenBack(fc);
    });

    test('a write that reads back differently: the old rules are back', async () => {
        const { fc, save } = await opened();
        atWrite(fc, 2, () => 'ignored');
        assert.equal(await save(CLICKS), RESTORED);
        takenBack(fc);
    });

    test('the link is lost: the dialog ends and asks for USB and battery off', async () => {
        const { fc, save } = await opened();
        fc.fault = () => (fc.writes >= 2 ? 'silent' : undefined);
        assert.equal(await save(CLICKS), POWER_OFF);
        toldPowerOff(fc);
    });

    test('the link is lost before any write: nothing is written', async () => {
        const { fc, save } = await opened();
        fc.fault = () => 'silent';
        assert.equal(await save(CLICKS), 'motorReorderSaveFailed');
        takenBack(fc);
        assert.equal(fc.writes, 0);
    });

    test('the old rules do not go back either: USB and battery off', async () => {
        const { fc, save } = await opened();
        fc.fault = (name) => (name === WRITE && fc.writes >= 2 ? 'ignored' : undefined);
        assert.equal(await save(CLICKS), POWER_OFF);
        toldPowerOff(fc);
    });

    test('a new connection meanwhile: nothing is written to it', async () => {
        const { fc, save } = await opened();
        const next = new SimulatedFc();
        atWrite(fc, 2, () => { setTimeout(() => { dropRequests(); connect(next); }, 1); return 'silent'; });
        assert.equal(await save(CLICKS), POWER_OFF);
        toldPowerOff(fc);
        assert.equal(next.writes, 0);
    });

    test('armed before the first write: nothing is written', async () => {
        const { fc, save } = await opened();
        fc.armed = true;
        assert.equal(await save(CLICKS), 'motorReorderReasonArmed');
        assert.equal(fc.writes, 0);
        takenBack(fc);
    });

    test('armed at the save: refused, the old rules are back', async () => {
        const { fc, save } = await opened();
        atWrite(fc, 5, () => { fc.armed = true; });
        assert.equal(await save(CLICKS), 'motorReorderReasonArmed');
        takenBack(fc);
    });

    test('the mixer profile was switched before saving: nothing is written', async () => {
        const { fc, save } = await opened();
        fc.ram.reverse(); // the other one has the same rules
        fc.active = 1;
        assert.equal(await save(CLICKS), 'motorReorderFcChanged');
        assert.deepEqual([fc.writes, fc.saves], [0, 0]);
    });

    test('the mixer profile is switched while writing, also there and back: nothing is saved, USB and battery off', async () => {
        for (const back of [null, 4]) {
            alerts.length = 0;
            const { fc, save } = await opened();
            fc.fault = (name) => {
                if (name === WRITE && fc.writes === 2) fc.active = 1;
                if (name === WRITE && fc.writes === back) fc.active = 0;
            };
            assert.equal(await save(CLICKS), POWER_OFF, `back at ${back}`);
            toldPowerOff(fc);
            if (back === null) assert.equal(fc.writes, 5, 'the old rules do not go into the other profile');
            // "Start over" and Save all the same: rules in the other profile are not saved
            fc.fault = () => {};
            fc.active = 0;
            assert.equal(await save(CLICKS), 'motorReorderFcChanged');
            unsaved(fc);
        }
    });

    test('switched after the last write: nothing is saved', async () => {
        const { fc, save } = await opened();
        let reads = 0;
        fc.fault = (name) => { if (name === 'MSP2_COMMON_MOTOR_MIXER' && fc.writes && !reads++) fc.active = 1; };
        assert.equal(await save(CLICKS), POWER_OFF);
        toldPowerOff(fc);
    });

    test('the answer to the save is lost: USB and battery off, and what a late one saves is the complete new order', async () => {
        const { fc, save } = await opened();
        fc.fault = (name) => (name === 'MSP_EEPROM_WRITE' ? 'answer lost' : undefined);
        assert.equal(await save(CLICKS), POWER_OFF);
        assert.deepEqual([fc.ram, fc.eeprom, alerts], [[NEW, EMPTY], [NEW, EMPTY], [POWER_OFF]]);
    });

    test('the dialog is closed while writing: the old rules go back, and the tab waits for that', async () => {
        const { fc, start, outputs } = await opened();
        let left;
        // leaving the tab drops the request under way
        assert.equal(outputs.isSaving(), false);
        atWrite(fc, 3, () => { assert.equal(outputs.isSaving(), true); setTimeout(() => { dropRequests(); left = outputs.cleanup().then(() => copy(fc.ram[0])); }, 1); return 'silent'; });
        assert.equal(await settled(start(CLICKS)), RESTORED);
        assert.deepEqual(await settled(left), OLD);
        takenBack(fc);
        assert.deepEqual([outputs.cleanup(), outputs.isSaving()], [null, false], 'nothing to wait for any more');
    });

    test('a VTOL: saving the same way until its own write is through', async () => {
        const { fc } = await opened();
        fc.ram[1] = copy(OLD); // motors in both profiles
        assert.equal(await settled(new Promise((done) => { mspHelper.loadMotorMixRules(() => done()); })), 'saved');
        let through;
        const { outputs, start } = dialogOn(fc, () => new Promise((resolve, reject) => { through = reject; }));
        const saved = settled(start(CLICKS));
        assert.equal(outputs.isSaving(), true);
        const left = outputs.cleanup();
        through('motorReorderRestored');
        assert.equal(await saved, RESTORED);
        await left;
        assert.equal(outputs.isSaving(), false);
    });

    // What the app can send that makes the FC save, by hand from fc_msp.c; the calibrations save when they are done
    const SAVES = ['MSP_EEPROM_WRITE', 'MSP_WP_MISSION_SAVE', 'MSP_SELECT_SETTING', 'MSP2_INAV_SELECT_BATTERY_PROFILE', 'MSP2_INAV_SELECT_MIXER_PROFILE',
        'MSP_ACC_CALIBRATION', 'MSP_MAG_CALIBRATION', 'MSP2_INAV_OPFLOW_CALIBRATION'];
    const refused = (name) => MSP.send_message(MSPCodes[name], [0], false, () => {}) === false;

    test('while the FC has a part of the new order: no other save goes out, and the log says so', async () => {
        const { fc, save, reopen } = await opened();
        let tried = null;
        atWrite(fc, 2, () => { tried = SAVES.map(refused); assert.equal(reopen(), false, 'no second reorder beside the first'); });
        assert.equal(await save(CLICKS), 'saved');
        assert.deepEqual(tried, SAVES.map(() => true));
        assert.deepEqual([fc.saves, fc.eeprom], [1, [NEW, EMPTY]], 'its own save only');
        assert.deepEqual(GUI.logged, ['mspSaveHeld', 'configurationEepromSaved']);
        assert.equal(mspQueue.savesHeld, false);
        assert.equal(reopen(), true);
        heldSaves.holdSaves();
        assert.equal(reopen(), false, 'a reorder would let go of rules another write left');
        await settled(wizardFunctions.mspCall(MSPCodes.MSP_EEPROM_WRITE, false, true));
        assert.equal(fc.saves, 2, 'the save of the write itself (VTOL)');
    });

    test('the repeat of an older save does not go out either', async () => {
        const { fc, save } = await opened();
        // the older save is through, its answer lost: repeated after 5 s, while the second rule gets no answer
        fc.fault = (name) => {
            if (name === 'MSP_EEPROM_WRITE') return 'answer lost';
            return name === WRITE && fc.writes >= 2 && fc.writes <= 7 ? 'silent' : undefined;
        };
        MSP.send_message(MSPCodes.MSP_EEPROM_WRITE, false, false, () => {});
        await settled(new Promise((done) => { setTimeout(done, 100); }));
        assert.equal(fc.saves, 1);
        fc.saves = 0;
        assert.equal(await save(CLICKS), RESTORED);
        takenBack(fc);
    });

    // The next connection, 20 s later, also of an app started anew: which saves are refused then
    const reconnect = async (to, uptime, uid) => {
        mock.timers.tick(20_000);
        dropRequests();
        connect(to);
        Object.assign(FC.CONFIG, { uid });
        to.uptime = uptime;
        assert.equal(await settled(heldSaves.checkHeldSaves()), 'saved');
        return SAVES.map((name) => mspQueue.refusesSave({ code: MSPCodes[name] }));
    };

    test('rules nobody could take back: no save, also after a reconnect, until this FC has booted', async () => {
        const { fc, save } = await opened();
        fc.fault = (name) => (name === WRITE && fc.writes >= 2 ? 'ignored' : undefined);
        assert.equal(await save(CLICKS), POWER_OFF);
        assert.ok((await reconnect(fc, 200)).every(Boolean), 'the same FC, on all the time');
        assert.equal(mspQueue.refusesSave({ code: MSPCodes.MSP_SET_REBOOT }), false, 'the way out');
        assert.ok((await reconnect(new SimulatedFc(), 5, 'FC-2')).every((r) => !r), 'another FC');
        heldSaves.holdSaves();
        heldSaves.releaseSaves(); // its mixer is written meanwhile
        assert.ok((await reconnect(fc, 300)).every(Boolean), 'the first one again');
        fc.fault = (name) => (name === 'MSP2_INAV_MISC2' ? 'refused' : undefined);
        assert.ok((await reconnect(fc, 5)).every(Boolean), 'not known whether it has booted');
        fc.fault = () => {};
        assert.ok((await reconnect(fc, 5)).every((r) => !r), 'power cycled');
    });

    // Else it would save what the way back has written until then
    test('a save of the write itself is not repeated once its caller has given up, also with the clock set back', async () => {
        const { fc } = await opened();
        let sent = 0;
        fc.fault = () => { sent++; return 'silent'; };
        for (const [name, repeated] of [['MSP_EEPROM_WRITE', false], ['MSP2_INAV_SELECT_MIXER_PROFILE', true], ['MSP_SELECT_SETTING', true]]) {
            for (const back of [0, 4000]) {
                sent = 0;
                heldSaves.holdSaves();
                assert.equal(await settled(wizardFunctions.mspCall(MSPCodes[name], [1], true)), `No answer to ${name}`);
                const givenUp = sent;
                const now = Date.now;
                Date.now = () => now() - back; // the timers run on
                for (let s = 0; s < 60; s++) { mock.timers.tick(1000); await new Promise(setImmediate); }
                Date.now = now;
                assert.equal(givenUp > 1, repeated, `${name}: a single lost answer is made up for in time`);
                assert.equal(sent, givenUp, `${name}, clock ${back} ms back: sent again after its caller gave up`);
            }
        }
    });

    // What the message asks for is enough, whatever happened: nobody is locked out
    for (const [name, meanwhile, to, uptime, uid] of [
        ['USB and battery off', () => {}, (fc) => fc, 5],
        ['the FC was flashed: it starts anew with the same unique ID', () => {}, (fc) => fc, 15],
        ['another FC on the same port, on for longer', () => {}, () => new SimulatedFc(), 5000, 'FC-2'],
        ['the app crashed between the last rule and its check', () => { stored.savesHeld = { undefined: Date.now() }; }, (fc) => fc, 5],
        ['the clock of the computer was set back by an hour', async (fc) => {
            stored.savesHeld = { undefined: Date.now() + 3_600_000 };
            assert.ok((await reconnect(fc, 200)).every(Boolean), 'not known whether it has booted');
        }, (fc) => fc, 5],
    ]) {
        test(`saves go out again: ${name}`, async () => {
            const { fc, save } = await opened();
            fc.fault = (n) => (n === WRITE && fc.writes >= 2 ? 'ignored' : undefined);
            assert.equal(await save(CLICKS), POWER_OFF);
            assert.ok(refused('MSP_EEPROM_WRITE'));
            assert.equal(GUI.logged.at(-1), 'mspSaveHeld', 'and it is said why');
            fc.fault = () => {};
            await meanwhile(fc);
            assert.ok((await reconnect(to(fc), uptime, uid)).every((r) => !r));
        });
    }

    test('the mixer was set otherwise since the dialog opened: nothing is written', async () => {
        const { fc, save } = await opened();
        fc.answer = ((answer) => function (name, d) {
            const out = answer.call(this, name, d);
            if (name === 'MSP2_INAV_MIXER') out[2] = 1; // motorStopOnLow
            return out;
        })(fc.answer);
        assert.equal(await save(CLICKS), 'motorReorderFcChanged');
        assert.equal(fc.writes, 0);
    });

    test('the dialog is closed before the first or after the last write: nothing is saved', async () => {
        for (const [when, writes] of [[0, 0], [5, 10]]) {
            const { fc, save, close } = await opened();
            fc.fault = () => { if (fc.writes === when) close(); };
            await save(CLICKS);
            assert.equal(fc.writes, writes);
            takenBack(fc);
        }
    });

    test('every preset the dialog offers: the FC answers its rules as they were sent', () => {
        const presets = mixer.getList().filter((m) => m.motorMixer.length && getMotorPositions(m.image));
        assert.ok(presets.length > 5);
        for (const word of presets.flatMap((m) => m.motorMixer.flatMap(R.motorRuleWireValues))) assert.equal(motorWord(word / 1000 - 2), word);
    });

    test('Outputs tab: the next tab opens only once the save is through', async () => {
        const tab = read('tabs/outputs.js');
        const leave = async (saving, srxl2Calibrating = false) => {
            const log = [];
            const GUI = { connect_lock: false };
            const outputsTab = { srxl2Calibrating };
            const start = 'outputsTab.cleanup = function (callback) {';
            const from = tab.indexOf(start);
            new Function('outputsTab', 'motorReorderOutputs', 'GUI', 'MSP', 'MSPCodes', 'SRXL2_CAL_OFF', tab.slice(from, tab.indexOf('\n};', from) + 3))(outputsTab, { cleanup: () => saving }, GUI,
                { send_message: (code, data, sent, done) => done() }, MSPCodes, 0);
            outputsTab.cleanup(() => log.push(GUI.connect_lock ? 'left locked' : 'left'));
            const atOnce = log.length;
            assert.equal(GUI.connect_lock, atOnce === 0, 'no second disconnect while it waits');
            await new Promise(setImmediate);
            assert.ok(!log.includes('left locked'));
            return [atOnce, log.length];
        };
        for (const calibrating of [false, true]) {
            assert.deepEqual(await leave(null, calibrating), [1, 1]);
            assert.deepEqual(await leave(new Promise(() => {}), calibrating), [0, 0]);
            assert.deepEqual(await leave(Promise.resolve(), calibrating), [0, 1]);
        }
        // read by the profile selects and the disconnect (js/configurator_main.js, js/serial_backend.js)
        assert.match(tab, /^outputsTab\.holdsConnection = motorReorderOutputs\.isSaving;$/m);
    });
});

describe('a VTOL reorder that was cut off, on the next connection', () => {
    const recovery = async (answer, { backup = { profiles: [] }, reconnected = false, lost = false } = {}) => {
        const log = [];
        const fc = { CONFIG: {} };
        const env = { FC: fc, store: {}, STORE_BACKUPS: '', readPerFc: () => backup, i18n: { getMessage: (k) => k }, GUI: { log: (x) => log.push(x), handleReconnect: () => {} }, forget: () => log.push('forgotten'),
            dialog: { confirm: async (x) => { log.push(`ask ${x}`); if (reconnected) fc.CONFIG = {}; return answer; } }, vtolTask: async () => { if (lost) throw new Error('No answer'); log.push('written back'); }, restoreVtol: () => {},
            MSP: { send_message: () => log.push('reboot') }, MSPCodes: {} };
        return [await cut(read('tabs/vtolReorder.js'), 'async function vtolReorderRecovery(', env)(), log];
    };
    const ASK = 'ask motorReorderVtolRecoveryConfirm';

    test('the pilot is asked before anything is written or rebooted', async () => {
        assert.deepEqual(await recovery(true), [true, [ASK, 'written back', 'forgotten', 'motorReorderVtolRecovered', 'reboot']]);
        assert.deepEqual(await recovery(false), [false, [ASK, 'motorReorderVtolPending']], 'the backup stays');
        assert.deepEqual(await recovery(true, { backup: null }), [false, []], 'nothing cut off, nothing asked');
    });

    test('another connection while the question was open: its FC gets nothing', async () => {
        assert.deepEqual(await recovery(true, { reconnected: true }), [true, [ASK]]);
    });

    test('the backup cannot be written back: it stays for the next connection, no reboot', async () => {
        assert.deepEqual(await recovery(true, { lost: true }), [false, [ASK, 'motorReorderVtolRecoveryFailed']]);
    });
});

test('a VTOL reorder: the backup goes once the FC has the new or the old order, else it stays for the next connection', async () => {
    const save = async (error) => {
        const log = [];
        const tab = read('tabs/vtolReorder.js');
        const rules = [{ throttle: 1 }];
        const env = { FC: { MOTOR_RULES: { get: () => rules, getInactive: () => rules } }, REORDER_REASON: R.REORDER_REASON, layoutId: () => 'tiltQuad', wired: () => [0], vtolMotorPositions: () => [{}], picture: () => '',
            isTiltLayout: () => true, plainMotorRule: (r) => r, keep: () => {}, forget: () => log.push('forgotten'), vtolTask: (fn) => fn('io'),
            reorderVtolMotors: async ({ assignment, expected }, io) => { log.push([assignment, expected, io]); if (error) throw Object.assign(new Error(), error); } };
        env.failure = cut(tab, 'function failure(', env);
        const key = await cut(tab, 'function vtolReorderSource(', env)().save([0]).then(() => 'saved', (e) => e);
        assert.deepEqual(log.shift(), [[0], [rules, rules], 'io']);
        return [key, log];
    };
    assert.deepEqual(await save(null), ['saved', ['forgotten']]);
    assert.deepEqual(await save({ restored: true }), [RESTORED, ['forgotten']]);
    assert.deepEqual(await save({ part: 'expected' }), ['motorReorderFcChanged', ['forgotten']]);
    assert.deepEqual(await save({ restoreFailed: new Error() }), ['motorReorderVtolRestoreFailed', []]);
});

test('Yes/No questions belong to the window: nothing in the app can be clicked behind them', async () => {
    const mainWindow = {};
    const asked = [];
    const main = read('js/main/main.js');
    const from = main.indexOf("ipcMain.handle('dialog.confirm'");
    assert.ok(from >= 0);
    let answer;
    new Function('ipcMain', 'dialog', 'mainWindow', 'path', '__dirname', main.slice(from, main.indexOf('\n  });', from) + 6))(
        { handle: (name, fn) => { answer = fn; } }, { showMessageBox: async (...args) => { asked.push(args); return { response: 0 }; } }, mainWindow, { join: () => '' }, '');
    assert.equal(await answer(null, 'question'), true);
    assert.equal(asked[0][0], mainWindow);
    assert.equal(asked[0][1].message, 'question');
});

test('the dialog while it saves: it cannot be closed, and no key reaches the page behind it', () => {
    const calls = [];
    const PHASE = { SAVING: 'saving', WARNING: 'warning', DONE: 'done', ERROR: 'error', ROTATION: 'rotation' };
    const state = { modal: { disable: () => calls.push('disable'), enable: () => calls.push('enable'), close: () => calls.push('close') }, source: {} };
    const $ = () => new Proxy({}, { get: () => $ });
    const env = { state, PHASE, $, hasRotationCheck: () => false, canSaveAfterRotation: () => false, isLastRotationOutput: () => false, updateTargets: () => {} };
    const [showScreen, onKeyDown] = ['function showScreen(', 'function onKeyDown('].map((start) => cutLoose(read('js/motorReorderDialog.js'), start, env));
    showScreen(PHASE.SAVING);
    let prevented = false;
    onKeyDown({ key: 'Escape', preventDefault: () => { prevented = true; } });
    assert.deepEqual([calls, prevented], [['disable'], true]);
    showScreen(PHASE.WARNING);
    onKeyDown({ key: 'Escape' });
    assert.deepEqual(calls.slice(1), ['enable', 'close']);
});
