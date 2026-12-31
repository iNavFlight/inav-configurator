#!/usr/bin/env node
/**
 * Servo wizard, fixed wing: the mixer profile is switched on the radio while the wizard writes. MSP
 * writes go to the active profile, the EEPROM write saves both. What the page saves may never differ
 * from its plan in the run's profile, nor from before the run in the other one.
 * The page's own functions (tabs/servoWizard.js, cut out of the source: the module needs the browser)
 * run with the real MSPHelper against a simulated FC with two profiles, RAM and EEPROM.
 * Firmware (inav maintenance-10.x): fc_msp.c:652-660, :716-724 (active profile first, then the other),
 * :2631-2651, :2840-2850, :3751-3764 (writes to the active one), :3153-3161 (EEPROM, refused while
 * armed), :1765 (mixer settings of the active one only), mixer_profile.c outputProfileHotSwitch.
 */

import { test, describe, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { copy, read, slice } from './helpers/cut.mjs';
import { dataModule } from './helpers/dataModule.mjs';
import { makeHarness } from './helpers/harness.mjs';
import { motorWord } from './helpers/firmwareMotor.mjs';
import { makeMspLoader } from './helpers/mspHelperLoader.mjs';
import * as G from '../js/servoWizardGenerator.js';
import * as S from '../js/servoWizardSession.js';
import BitHelper from '../js/bitHelper.js';
import ServoMixRule from '../js/servoMixRule.js';
import ServoMixerRuleCollection from '../js/servoMixerRuleCollection.js';
import { fixedWingKind } from '../js/fixedWingTuning.js';
import { leaveSequence } from '../js/servoWizardUi.js';
import interval from '../js/intervals.js';

const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'servo-wizard-profile-switch.test.mjs', 'servo-wizard-profile-switch-');
const { urls, realModuleUrl, loadMspHelper } = makeMspLoader(repoRoot, rewriteAndWrite);
const mspFc = globalThis.__profileSwitchFc = {};
const motorMixRule = rewriteAndWrite('js/motorMixRule.js', [[/^import\s+\{ constrain \} from '\.\/helpers';$/m, 'const constrain = (v, lo, hi) => Math.min(hi, Math.max(lo, v));', 'import constrain']], 'motorMixRule-generated');
const { default: MotorMixerRuleCollection } = await import(rewriteAndWrite('js/motorMixerRuleCollection.js', [[/^import MotorMixRule from '\.\/motorMixRule';$/m, `import MotorMixRule from '${motorMixRule}';`, 'import MotorMixRule']], 'motorMixerRuleCollection-generated'));
const { default: mspHelper } = await import(loadMspHelper({ FC: dataModule('export default globalThis.__profileSwitchFc;'), MotorMixRule: motorMixRule,
    ServoMixRule: realModuleUrl('js/servoMixRule.js'), BitHelper: realModuleUrl('js/bitHelper.js'),
    GUI: dataModule('export default { PROFILES_CHANGED: { CONTROL: 1, BATTERY: 2, MIXER: 4 }, updateStatusBar() {}, updateProfileChange: (r) => globalThis.__profileSwitchGui.updateProfileChange(r) };') }));
const { default: MSPCodes } = await import(urls.mspCodes);

// The on time of the FC and the clock of the computer pass only where the test says so
mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
const tab = read('tabs/servoWizard.js');
const part = (start, end, source = tab) => slice(source, start, end);

// Small lists, so that the switch can be tried at every request
const RULES = 6;
const MOTORS = 2;
const SERVOS = 5;
const NAMES = Object.fromEntries(Object.entries(MSPCodes).map(([k, v]) => [v, k]));
const rule = (target, input, rate, condition = -1) => ({ target, input, rate, speed: 0, condition });
const motor = (throttle, yaw = 0) => ({ throttle, roll: 0, pitch: 0, yaw });
const pad = (list, n, empty) => Array.from({ length: n }, (_, i) => ({ ...(list[i] ?? empty) }));
const servoSlots = (...list) => pad(list, RULES, rule(0, 0, 0));
const motorSlots = (...list) => pad(list, MOTORS, motor(0));
const servoCfg = (middle = 1500) => ({ min: 1000, max: 2000, middle, rate: 100 });

// servo 4 of the build has no rule in either profile: the provisional mixer and a reboot are needed
const AIRPLANE = { platform: 1, preset: 3, flaps: 0, yawDir: 0, stop: 0, servo: servoSlots(rule(1, 0, 100), rule(2, 0, 100), rule(3, 1, 100)), motor: motorSlots(motor(1)) };
const HOVER = { platform: 0, preset: 26, flaps: 0, yawDir: 1, stop: 0, servo: servoSlots(rule(1, 38, 100), rule(2, 38, -100), rule(3, 1, 50)), motor: motorSlots(motor(1, 0.3), motor(1, -0.3)) };
const PRESET = 14; // of the build
// by hand: the provisional mixer has 1 % of FEATURE FLAPS (14) on servo 1..n
const PROVISIONAL = { ...AIRPLANE, preset: PRESET, servo: servoSlots(rule(1, 14, 1), rule(2, 14, 1), rule(3, 14, 1), rule(4, 14, 1)) };
const FINAL_RULES = [rule(1, 0, 100), rule(2, 0, -100), rule(3, 1, 80), rule(4, 2, 90)];
const FINAL = { ...AIRPLANE, preset: PRESET, servo: servoSlots(...FINAL_RULES) };
const withMotors = (profile, ...list) => ({ ...profile, motor: motorSlots(...list) });

class Fc {
    constructor(own = AIRPLANE, other = HOVER, { single = false } = {}) {
        this.ram = copy({ p: [own, other], servo: Array.from({ length: SERVOS }, () => servoCfg()) });
        this.eeprom = copy(this.ram);
        Object.assign(this, { active: 0, armed: false, bootAt: Date.now() - 100_000, requests: 0, saves: [], log: [], before: () => {}, after: () => {}, single });
    }
    // The switch on the radio stays where it is
    powerCycle() {
        this.ram = copy(this.eeprom);
        this.bootAt = Date.now();
        mock.timers.tick(10_000);
        this.booted?.();
    }
    // Returns the answer's bytes; flips of the switch come in `before`
    answer(code, d) {
        const name = NAMES[code] ?? String(code);
        this.requests++;
        this.before(name, this.requests, d);
        this.log.push(name);
        const p = this.ram.p[this.active];
        // built with one mixer profile (MAX_MIXER_PROFILE_COUNT 1): no second block
        const other = this.single ? { servo: [], motor: [] } : this.ram.p[1 - this.active];
        const out = [];
        const u16 = (v) => out.push(v & 0xff, (v >> 8) & 0xff);
        const s16 = (i) => ((d[i] | d[i + 1] << 8) << 16) >> 16;
        switch (name) {
            case 'MSPV2_INAV_STATUS':
                [0, 0, 0, 0].forEach(u16);
                out.push(0);
                u16(this.armed ? 1 << 2 : 0);
                u16(0);
                out.push(...new Array(8).fill(0), this.active);
                break;
            case 'MSP2_INAV_MISC2': {
                const s = Math.floor((Date.now() - this.bootAt) / 1000);
                u16(s & 0xffff);
                u16(s >> 16);
                break;
            }
            case 'MSP2_INAV_MIXER':
                out.push(p.yawDir, 0, p.stop, p.platform, p.flaps);
                u16(p.preset);
                out.push(MOTORS, SERVOS, RULES);
                break;
            case 'MSP2_INAV_SET_MIXER':
                Object.assign(p, { yawDir: +d[0], stop: +d[2], platform: d[3], flaps: +d[4], preset: s16(5) });
                break;
            case 'MSP2_INAV_SERVO_MIXER':
                [...p.servo, ...other.servo].forEach((r) => { out.push(r.target, r.input); u16(r.rate); out.push(r.speed, r.condition & 0xff); });
                break;
            case 'MSP2_INAV_SET_SERVO_MIXER':
                p.servo[d[0]] = { target: d[1], input: d[2], rate: ((d[3] & 0xff | d[4] << 8) << 16) >> 16, speed: d[5], condition: (d[6] << 24) >> 24 };
                break;
            case 'MSP2_COMMON_MOTOR_MIXER':
                [...p.motor, ...other.motor].forEach((r) => [r.throttle, r.roll, r.pitch, r.yaw].forEach((v) => u16(motorWord(v))));
                break;
            case 'MSP2_COMMON_SET_MOTOR_MIXER':
                p.motor[d[0]] = Object.fromEntries(['throttle', 'roll', 'pitch', 'yaw'].map((k, i) => [k, ((d[1 + 2 * i] | d[2 + 2 * i] << 8) - 2000) / 1000]));
                break;
            case 'MSP2_INAV_SERVO_CONFIG':
                this.ram.servo.forEach((c) => { u16(c.min); u16(c.max); u16(c.middle); out.push(c.rate); });
                break;
            case 'MSP2_INAV_SET_SERVO_CONFIG':
                this.ram.servo[d[0]] = { min: s16(1), max: s16(3), middle: s16(5), rate: d[7] };
                break;
            case 'MSP_EEPROM_WRITE':
                if (this.armed) throw new Error('MSP_EEPROM_WRITE refused by the FC');
                this.eeprom = copy(this.ram);
                this.saves.push(copy(this.ram.p));
                break;
            default:
                throw new Error(`simulated FC: ${name}`);
        }
        this.after(name);
        return new DataView(Uint8Array.from(out).buffer);
    }
}

const FUNCTIONS = ['function readServoRulesPlain(', 'function saveToEeprom(', 'function writeServoRule(', 'async function sendServoRules(', 'function readMotorRulesPlain(', 'function takeMotorMixer(', 'function writeMotorRule(',
    'async function writeMotorRules(', 'function motorPlanWrites(', 'function servoConfigPayload(', 'function putServoRules(', 'function saveRun(', 'function readRun(', 'async function readUptime(', 'async function markBoot(', 'function clearRun(',
    'async function continueTarget(', 'function hasProvisional(', 'function startBuildRun(', 'async function requireRunProfile(', 'async function holdAbort(', 'async function restoreRunRam(', 'function currentFcPlain(', 'async function writeServoConfigs(', 'function setMixerConfigForBuild(', 'async function writeFinalToRam(',
    'async function writeRunServoConfigs(', 'async function restoreBackupToFc(', 'function endRun(', 'async function abortAndRestore(', 'async function undoRun(', 'function resetRun(', 'async function releasePose(', 'async function restoreDeflectionBackup(',
    'async function withPollPaused(', 'async function guarded(', 'function userAction(', 'function setBusy('];
const CONSTANTS = ['const plainRule = ', 'const plainMotorRule = ', 'const onAirplane = ', 'const runServoConfigs = ', 'const ARMED_BIT = ', 'const savesAndReboots = '];
// of the fix; the version before it has none of them, and saveMixerConfig as a constant
const FIX = ['async function saveMixerConfig(', 'async function readOwnMixer(', 'function updateRun(', 'async function readProfiles(', 'async function readBeforeRun(', 'async function mixedLeft(', 'async function requireOtherProfile(', 'function mixedProfiles(', 'function runMixed(', 'async function requirePlanned(', 'async function freeServosDisarmed(', 'function tuningKind(',
    'async function readBesidePage(', 'async function mixedByThrows(', 'async function readBeforeThrows(', 'async function refuseMixedThrows(', 'function writing('];
const present = (list, end) => list.filter((s) => tab.includes(`\n${s}`)).map((s) => part(`\n${s}`, end));
const SOURCE = [...FUNCTIONS.map((s) => part(`\n${s}`, '\n}')), ...present(FIX, '\n}'), ...CONSTANTS.map((s) => part(`\n${s}`, ';\n')), ...present(['const throwsLeft = ', 'const saveMixerConfig = ', 'const otherProfile = ', 'let throwsBefore = ', 'const switchedInThrows = '], ';\n'), part('\nconst fcIo = {', '\n};'),
    `const ACTIONS = { ${["    'build-next': async () => {", "    'write-provisional': async () => {", '    apply: async () => {', '    resume: async () => {'].map((s) => part(s, '\n    },')).join('\n')} };`,
    // a VTOL starts its run with its own action (tabs/servoWizardVtol.js)
    `const VTOL_START = { ${part("    'build-next': async () => {", '\n    },', read('tabs/servoWizardVtol.js'))} };`,
    `async function ${part('writeDeflections(servos, backup', '\n    }')}`,
    `const connect = { ${part('    async resume() {', '\n    },')} };`,
    part('\nconst pollRun = ', ';'),
    // the ways a user starts them: a button, leaving the tab, "Save" of the Throws Wizard
    `Object.assign(ACTIONS, { 'to-control': writeFinalToRam, abort: abortAndRestore, leave: undoRun });
    let clicked;
    const $view = { on: (event, selector, fn) => { clicked = fn; } };
    ${part("    $view.on('click.servoWizard', '[data-action]'", '\n    });')}
    const { cleanup } = { ${part('    cleanup(callback) {', '\n    },')} };
    const servoWizard = { writeDeflections, fc: { writing: (fn) => writing(fn) } };
    ${part('\nfunction save() {', '\n}', read('tabs/servoDeflections.js'))}`].join('\n');

const POLL = 'global_data_refresh';
const pollPaused = () => interval.list().find((i) => i.name === POLL).paused;

/*
 * The page connected to `fc`; store: the configurator's, kept over a reconnect. motors: the build's
 * motor rules, written if they differ from the airplane's.
 */
function page(fc, { store = {}, motors = [motor(1)], armed = false, problems = () => [] } = {}) {
    fc.armed = armed;
    const FC = Object.assign(mspFc, { CONFIG: { profile: 0, battery_profile: 0, mixer_profile: 0, armingFlags: 0 }, MIXER_CONFIG: {}, SERVO_CONFIG: [], SERVO_RULES: new ServoMixerRuleCollection(), MOTOR_RULES: new MotorMixerRuleCollection(),
        getServoMixInputName: (i) => `in${i}` });
    const W = { page: 'build', build: { ailerons: 1 }, gen: { servoCount: 4, surfaces: [], build: {} }, backup: null, safety: {}, session: null, pose: null, otherRules: [], ownMotorRules: null, otherMotorRules: null, recovery: Promise.resolve(true),
        busy: false, working: false, leaving: false, queued: false, pollHolds: 0, pollPaused: false };
    const said = [];
    const queue = { savesHeld: false };
    fc.booted = () => { queue.savesHeld = false; }; // js/heldSaves.js on the next connection
    // what the tab does on its own, off until live(): the status poll sees the switch as soon as it can,
    // before every request of the page; a reload drops that request, as GUI.tab_switch_cleanup does
    const ui = { on: false, events: [], requests: 0, flipAt: 0, dropped: false, alert: () => {}, text: (k, a) => `[${[k, ...a].join('|')}]` };
    const status = () => {
        const view = fc.answer(MSPCodes.MSPV2_INAV_STATUS);
        mspHelper.processData({ code: MSPCodes.MSPV2_INAV_STATUS, message_buffer: view.buffer, message_length_expected: view.byteLength, unsupported: 0, callbacks: [] });
    };
    const GUI = globalThis.__profileSwitchGui = { PROFILES_CHANGED: { CONTROL: 1, BATTERY: 2, MIXER: 4 }, connected_to: true, log: (x) => { said.push(x); ui.events.push(`log ${x}`); },
        updateActivatedTab: () => { if (ui.on) { ui.events.push('reload'); ui.dropped = true; } } };
    new Function('GUI_control', 'GUI', 'FC', 'i18n', '$', part('GUI_control.prototype.updateProfileChange = ', '\n};', read('js/gui.js')))(
        { prototype: GUI }, { ...GUI, get profile_change_held() { return GUI.profile_change_held; }, log: () => {} }, FC, { getMessage: (k) => k }, () => ({ val() {} }));
    const request = () => {
        if (!ui.on) return;
        if (++ui.requests === ui.flipAt) fc.active = 1;
        if (!pollPaused()) status();
        if (ui.dropped) {
            ui.dropped = false;
            throw new Error('No answer to MSPV2_INAV_STATUS');
        }
    };
    const D = { working: false, closing: false, saving: null, loaded: { 1: servoCfg() }, error: null };
    const plan = () => {
        const write = JSON.stringify(own.readMotorRulesPlain().map((r) => r.throttle)) !== JSON.stringify(motors.map((r) => r.throttle));
        return { write, rules: motors, slots: write ? MOTORS : 0, outputs: motors.length };
    };
    const env = {
        ...G, ...S, W, FC, BitHelper, ServoMixRule, ServoMixerRuleCollection, MotorMixerRuleCollection, MSPCodes, mspHelper, MSP: { getCodeName: (c) => NAMES[c] }, WIZARD_HAS_FLAPS: false, FIRST_SERVO: 1, STORE_RUN: 'runs', STORE_RUN_SINGLE: 'run', PLATFORM: { AIRPLANE: 1 }, GUI, interval,
        mspQueue: queue, holdSaves: () => { queue.savesHeld = true; }, releaseSaves: () => { queue.savesHeld = false; },
        mspCall: async (code, data) => {
            request();
            // js/serial_queue.js refuses it
            if (NAMES[code] === 'MSP_EEPROM_WRITE') assert.equal(queue.savesHeld, false, 'all of it is read back before the save');
            const view = fc.answer(code, data);
            if (/SET_(SERVO_|MOTOR_)?MIXER$/.test(NAMES[code])) assert.equal(queue.savesHeld, true, 'nothing else saves from here on');
            if (NAMES[code] !== 'MSP2_INAV_MISC2') mspHelper.processData({ code, message_buffer: view.buffer, message_length_expected: view.byteLength, unsupported: 0, callbacks: [] });
            return { data: view };
        },
        store: { get: (k, d) => store[k] ?? d, set: (k, v) => { store[k] = copy(v); }, delete: (k) => { delete store[k]; } },
        writePerFc: (s, key, _, v) => { store[key] = copy(v); return true; }, readPerFc: (s, key) => copy(store[key] ?? null), fcKey: () => 'FC-1',
        t: (k, a = []) => ui.text(k, a), plain: (k, a) => ui.text(k, a), esc: String, errorText: (e) => e.message, normalizeBuild: (b) => b, freshVtol: () => ({}), isVtol: () => false, manualMode: { without: (fn) => fn(), want: async () => {} },
        generateBuild: () => ({ servoCount: 4 }), presetFor: () => PRESET, buildIndexes: () => [1, 2, 3, 4], motorPlanFor: plan, requireMotorRules: () => {}, requireLogicConditions: () => {}, readLogicConditionsPlain: () => [],
        withFcWiring: (b) => b, fcWiring: () => null, generateForFc: () => W.gen,
        writeLogicConditionSlots: async () => {}, loadLogicConditions: async () => {}, backupSlots: () => [], writePwmOutput: async () => {}, outputWanted: () => false, provisionalReady: () => true, provisionalFrees: () => null, freedText: () => '', motorCount: () => 1, bootedWithMore: () => false,
        toReboot: () => { W.page = 'reboot'; }, abortAsks: () => null, restoresOldMotors: () => false, stopWatchdog: () => {}, hideView: () => { W.page = null; }, skipServoPages: () => {}, open: async (p) => { W.page = p; }, leavePlan: () => ({ hold: W.ramDirty, restoreBackup: W.ramDirty }), leaveState: () => ({}),
        preflightProblems: () => problems(W, FC), problemText: (p) => p.code, saveBuild: () => {}, savedEntry: () => null, servoOutputs: () => ({ positions: [] }), runChecks: () => [], endpointMemory: () => ({}), radioChannelPlan: () => [], runGen: () => ({}),
        refusePlanErrors: () => {}, runApplied: () => { store.runs = null; }, presetAirframe: () => null, fixedWingKind: () => null, applyTuning: async () => {},
        rebootFc: () => { fc.powerCycle(); }, rememberThrows: () => { said.push('stored'); },
        dialog: { alert: async (x) => { ui.events.push(`alert ${x}`); ui.alert(); } }, render: () => {}, console: { error: () => {} }, closeNotice: () => {}, saving: (fn) => fn(), waitIdle: async () => {}, leaveSequence, LEAVE_TIMEOUT_MS: 60_000, IDLE_TIMEOUT_MS: 30_000, MSP_TIMEOUT_MS: 5000,
        cleanupMotorStep: () => {}, stopMotorStep: () => {}, disposeViewer: () => {}, disposeTips: () => {}, MOTOR_ACTIONS: {}, VTOL_ACTIONS: {}, $: (x) => ({ hasClass: () => false, data: () => x, on() {}, off() {} }),
        D, holder: () => ({ cancel() {}, release: async () => {}, releaseNow: async () => {}, forgetUnsaved() {} }), load: async () => { await own.fcIo.readServoRules(); D.error = null; }, positionMemory: () => ({}),
        changedServos: () => [{ index: 1, ...servoCfg(1520) }], changedPositions: () => [{ slot: 1, ...rule(2, 0, 80), loaded: 100 }, { slot: 2, ...rule(3, 1, 60), loaded: 100 }],
    };
    const own = new Function(...Object.keys(env), `${SOURCE}; return { ACTIONS, VTOL_START, connect, writeFinalToRam, abortAndRestore, undoRun, writeDeflections, readMotorRulesPlain, takeMotorMixer, fcIo, cleanup, save, click: (name) => clicked.call(name, { preventDefault() {} }) };`)(...Object.values(env));
    const attempt = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };
    const load = async () => { // as loadState
        W.mixerProfile = W.backup ? W.mixerProfile : await own.fcIo.mixerProfile();
        for (const name of ['MSP2_INAV_MIXER', 'MSP2_INAV_SERVO_MIXER', 'MSP2_INAV_SERVO_CONFIG']) await env.mspCall(MSPCodes[name]);
        own.takeMotorMixer(await env.mspCall(MSPCodes.MSP2_COMMON_MOTOR_MIXER));
    };
    const s = { W, fc, store, said, plan, load, ui, D, GUI, status, queue, ...own,
        live: () => { ui.on = true; interval.add(POLL, status, 1e6); },
        clickThrough: async (name) => { own.click(name); while (W.working) await new Promise(setImmediate); },
        // a new run from the build page, up to the reboot page
        start: async () => { Object.assign(W, { lcTouched: [], motorSlots: 0, provisionalSaved: false, ramDirty: false }); await load(); await own.ACTIONS['build-next'](); },
        // the final mixer after the identification: the reviewed rules, a trimmed servo 1
        identified: () => { W.motorPlan = plan(); W.assignment = []; W.checks = {}; W.lc = {}; if (W.motorPlan.write) W.motorSlots = MOTORS; W.lcWrites = []; W.mixer = { rules: copy(FINAL_RULES), servos: [{ index: 1, ...servoCfg(1520) }] }; W.page = 'review'; },
        provisional: () => attempt(own.ACTIONS['write-provisional']), final: () => attempt(own.writeFinalToRam), apply: () => attempt(own.ACTIONS.apply),
        abort: () => attempt(own.abortAndRestore), resume: () => attempt(own.ACTIONS.resume), leave: () => attempt(own.undoRun),
    };
    return s;
}

// The configurator connects again: a new page, the run from the store
async function reconnect({ fc, store }, opts = {}) {
    mock.timers.tick(20_000);
    const s = page(fc, { ...opts, store });
    for (const name of ['MSP2_INAV_MIXER', 'MSP2_INAV_SERVO_MIXER']) mspHelper.processData({ code: MSPCodes[name], message_buffer: fc.answer(MSPCodes[name]).buffer, unsupported: 0, callbacks: [] });
    await s.connect.resume();
    const motors = fc.answer(MSPCodes.MSP2_COMMON_MOTOR_MIXER);
    mspHelper.processData({ code: MSPCodes.MSP2_COMMON_MOTOR_MIXER, message_buffer: motors.buffer, unsupported: 0, callbacks: [] });
    s.takeMotorMixer({ data: motors });
    return s;
}

// The switch to the other profile at the nth write of a kind, and back at a later one
function flip(fc, name, nth, back = null) {
    let n = 0;
    fc.before = (code) => {
        if (code !== name) return;
        n++;
        if (n === nth) fc.active = 1;
        if (n === back) fc.active = 0;
    };
}
const SERVO_RULE = 'MSP2_INAV_SET_SERVO_MIXER';
const MIXED = /^\[servoWizardProfilesMixed\|/;
const names = (...parts) => `[servoWizardProfilesMixed|${parts.map(([key, profile]) => (profile ? `[servoWizardPartOfProfile|[servoWizardPart_${key}]|${profile}]` : `[servoWizardPart_${key}]`)).join(', ')}|1]`;

const maybe = (...parts) => names(...parts).replace('ProfilesMixed', 'OtherProfileMaybeMixed');

// The airplane has rules for all four servos of the build: no reboot, straight to the safety page
const FOUR = { ...AIRPLANE, servo: servoSlots(rule(1, 0, 100), rule(2, 0, 100), rule(3, 1, 100), rule(4, 2, 100)) };
async function onSafety() {
    const s = page(new Fc(FOUR));
    await s.start();
    assert.deepEqual([s.W.page, s.W.provisionalSaved, s.W.ramDirty], ['safety', false, false]);
    return s;
}

async function onReboot(opts) {
    const s = page(new Fc(...(opts?.fc ?? [])), opts);
    await s.start();
    assert.equal(s.W.page, 'reboot');
    return s;
}
async function onReview(opts) {
    const s = await onReboot(opts);
    assert.equal(await s.provisional(), null);
    s.identified();
    return s;
}

describe('the switch flips while the wizard writes: nothing is saved but the plan and the other profile as it was', () => {
    test('A: no flip: provisional, final mixer, abort, each saved as planned', async () => {
        const s = await onReview();
        assert.deepEqual(s.fc.eeprom.p, [PROVISIONAL, HOVER]);
        assert.deepEqual([await s.final(), await s.apply()], [null, null]);
        assert.deepEqual(s.fc.eeprom.p, [FINAL, HOVER]);
        assert.equal(s.queue.savesHeld, false);
        assert.equal(s.fc.eeprom.servo[1].middle, 1520);
        const back = await onReview();
        assert.equal(await back.abort(), null);
        assert.deepEqual(back.fc.eeprom.p, [AIRPLANE, HOVER]);
        assert.equal(back.store.runs, null);
    });

    test('B: during the provisional mixer, then switched back: "Abort and restore" saves nothing until a power cycle, after it all is as before', async () => {
        const s = await onReboot();
        flip(s.fc, SERVO_RULE, 3);
        assert.match(await s.provisional(), MIXED);
        s.fc.active = 0;
        assert.match(await s.abort(), MIXED);
        assert.equal(s.W.stopped, false, 'the page does not say that it waits for "Propeller removed"');
        assert.deepEqual([s.fc.eeprom.p, s.fc.saves.length], [[AIRPLANE, HOVER], 0]);
        assert.equal(s.queue.savesHeld, true, 'nor can another tab');
        s.fc.powerCycle();
        const again = await reconnect(s);
        assert.equal(again.W.page, 'interrupted');
        assert.equal(await again.abort(), null);
        assert.deepEqual(again.fc.eeprom.p, [AIRPLANE, HOVER]);
        assert.equal(again.store.runs, null);
    });

    test('C: during the final mixer in RAM, then switched back: told there, "Apply" saves nothing', async () => {
        const s = await onReview();
        flip(s.fc, SERVO_RULE, 3);
        assert.match(await s.final(), MIXED);
        s.fc.active = 0;
        assert.match(await s.apply(), MIXED);
        assert.deepEqual([s.fc.eeprom.p, s.fc.saves.length], [[PROVISIONAL, HOVER], 1]);
    });

    test('D: there and back within the provisional mixer: told which rules are wrong, nothing saved', async () => {
        const s = await onReboot();
        flip(s.fc, SERVO_RULE, 2, 4);
        assert.equal(await s.provisional(), names(['servoRules', 1], ['servoRules', 2]));
        assert.deepEqual([s.fc.eeprom.p, s.fc.saves.length], [[AIRPLANE, HOVER], 0]);
        // trying again without the power cycle
        assert.match(await s.provisional(), MIXED);
        assert.equal(s.fc.saves.length, 0);
    });

    // the same rules in both: a rule that lands in the other profile changes nothing there
    test('the motor rules and the mixer settings too', async () => {
        const s = await onReboot({ motors: [motor(1), motor(1)] });
        flip(s.fc, 'MSP2_COMMON_SET_MOTOR_MIXER', 2);
        const { before } = s.fc;
        s.fc.before = (code) => { before(code); if (code === SERVO_RULE) s.fc.active = 0; };
        assert.equal(await s.provisional(), names(['motorRules', 1], ['motorRules', 2]));
        const settings = await onReboot();
        flip(settings.fc, 'MSP2_INAV_SET_MIXER', 1);
        const flips = settings.fc.before;
        settings.fc.before = (code) => { if (code !== 'MSP2_INAV_SET_MIXER') settings.fc.active = 0; flips(code); };
        assert.equal(await settings.provisional(), names(['mixer', 1]));
        assert.equal(settings.fc.ram.p[1].preset, PRESET, 'the hover profile has the settings, MSP does not show it');
        // nothing to be seen over MSP, also after a reconnect without a power cycle
        settings.fc.before = () => {};
        for (const p of [settings, await reconnect(settings)]) assert.equal(await p.abort(), names(['mixer', 2]));
        assert.equal(settings.fc.saves.length, 0);
        settings.fc.powerCycle();
        // nothing was saved, but the wizard cannot see that: told once
        const again = await reconnect(settings);
        assert.deepEqual([await again.abort(), await again.abort()], [maybe(['mixer', 2]), null]);
        assert.deepEqual(settings.fc.eeprom.p, [AIRPLANE, HOVER]);
    });

    test('during the restore of "Abort and restore"', async () => {
        const s = await onReview();
        await s.final();
        flip(s.fc, SERVO_RULE, 2, 5);
        assert.match(await s.abort(), MIXED);
        assert.deepEqual([s.fc.eeprom.p, s.fc.saves.length, s.W.page], [[PROVISIONAL, HOVER], 1, 'interrupted']);
    });

    test('"Apply" saves only the plan: a servo or motor rule of the run\'s own profile that is another one by now', async () => {
        for (const [part, change] of [['servoRules', (p) => { p.servo[1].rate = 55; }], ['servoRules', (p) => { p.servo[5] = rule(1, 9, 20); }], ['motorRules', (p) => { p.motor[1].throttle = 0.5; }]]) {
            const s = await onReview({ motors: [motor(1), motor(1)] });
            assert.equal(await s.final(), null);
            s.W.finalMotors = [0, 1].map((index) => ({ index, ...motor(1) }));
            change(s.fc.ram.p[0]);
            assert.equal(await s.apply(), names([part, 1]));
            assert.equal(s.fc.saves.length, 1);
        }
    });

    test('leaving the wizard does not say "back as before the run" while the other profile is changed', async () => {
        const s = await onReview();
        flip(s.fc, SERVO_RULE, 3, 5);
        await s.final();
        s.said.length = 0;
        assert.match(await s.leave(), MIXED);
        assert.deepEqual(s.said, []);
        assert.ok(s.store.runs, 'the run stays');
    });

    test('a page older than the switch: the backup is the active profile\'s, not what the page has loaded', async () => {
        const s = page(new Fc());
        let reads = 0;
        // the switch moves there and back while the page loads
        s.fc.before = (code) => { if (code === 'MSP2_INAV_SERVO_MIXER') s.fc.active = reads++ ? 0 : 1; if (code === 'MSP2_INAV_SERVO_CONFIG') s.fc.active = 0; };
        await s.start();
        assert.deepEqual(s.W.backup.servoRules, AIRPLANE.servo.slice(0, 3));
        assert.deepEqual(s.W.backup.other, { servoRules: HOVER.servo, motorRules: HOVER.motor });
    });

    test('a motor slot gap that only the fresh read shows: refused, no backup, no run', async () => {
        // the page's own checks, with what the page holds at that moment
        const problems = (W, FC) => new Function('W', 'FC', 'preflight', `${part('function preflightProblems(', '\n}')}
            const motorSlotsKnown = () => true, motorProblems = () => [], readServoRulesPlain = () => [], isSitl = () => false, outputWanted = () => false, isVtol = () => false;
            return preflightProblems();`)(W, FC, S.preflight);
        const s = page(new Fc(), { problems });
        await s.load();
        assert.deepEqual(problems(s.W, mspFc), [], 'nothing on the page yet');
        s.fc.ram.p[0].motor = motorSlots(motor(0), motor(1));
        await assert.rejects(s.ACTIONS['build-next'](), { message: 'MOTOR_SLOT_GAP' });
        assert.deepEqual([s.W.backup, s.W.page, s.store.runs ?? null, s.fc.saves.length], [null, 'build', null, 0]);
        assert.ok(!s.fc.log.some((name) => name.includes('_SET_')), 'nothing written');
    });

    test('the backup of a new run: the switch at every request, back at every later one', async () => {
        for (const other of [HOVER, { ...HOVER, platform: 1 }]) {
            for (let on = 1; on <= 15; on++) {
                for (let off = on + 1; off <= 16; off++) {
                    const s = page(new Fc(AIRPLANE, other));
                    await s.start();
                    Object.assign(s.W, { backup: null, page: 'build' });
                    const start = s.fc.requests;
                    s.fc.before = (_, n) => { if (n - start === on) s.fc.active = 1; if (n - start === off) s.fc.active = 0; };
                    let error = null;
                    await s.ACTIONS['build-next']().catch((e) => { error = e.message; });
                    if (error) assert.match(error, /^\[servoWizard(OtherMixer|NoAirplane)Profile/);
                    else assert.deepEqual([s.W.backup.mixer.platformType, s.W.backup.mixer.appliedMixerPreset, s.W.backup.servoRules, s.W.backup.other],
                        [1, 3, AIRPLANE.servo.slice(0, 3), { servoRules: HOVER.servo, motorRules: HOVER.motor }], `flipped at ${on}, back at ${off}`);
                }
            }
        }
    });

    // Every request of the step as the moment of the flip, and every later one as the way back
    for (const [name, prepare, step, plan, motors] of [
        ['provisional mixer', onReboot, 'provisional', withMotors(PROVISIONAL, motor(1), motor(1)), [motor(1), motor(1)]],
        ['Apply', async (o) => { const s = await onReview(o); await s.final(); return s; }, 'apply', FINAL, [motor(1)]],
        ['Abort and restore', async (o) => { const s = await onReview(o); await s.final(); return s; }, 'abort', AIRPLANE, [motor(1), motor(1)]],
        ['Abort and restore of a run without a reboot', onSafety, 'abort', FOUR, [motor(1)]],
    ]) {
        test(`${name}: the switch at every request, back at every later one`, async () => {
            const clean = await prepare({ motors });
            const from = clean.fc.requests;
            assert.equal(await clean[step](), null);
            assert.deepEqual(clean.fc.eeprom.p, [plan, HOVER]);
            const count = clean.fc.requests - from;
            let refused = 0;
            for (let on = 1; on <= count; on++) {
                for (let off = on + 1; off <= count + 1; off++) {
                    const s = await prepare({ motors });
                    const start = s.fc.requests;
                    const { saves } = s.fc;
                    const before = saves.length;
                    s.fc.before = (_, n) => { if (n - start === on) s.fc.active = 1; if (n - start === off) s.fc.active = 0; };
                    const error = await s[step]();
                    for (const p of saves.slice(before)) assert.deepEqual(p, [plan, HOVER], `flipped at ${on}, back at ${off}`);
                    if (error) {
                        assert.equal(saves.length, before, `flipped at ${on}, back at ${off}: "${error}", but saved`);
                        refused++;
                        // left then: no record is given up while something is mixed
                        s.fc.before = () => {};
                        s.fc.active = 0;
                        await s.leave();
                        if (JSON.stringify(s.fc.ram.p[1]) !== JSON.stringify(HOVER)) assert.ok(s.store.runs, `flipped at ${on}, back at ${off}: the run is gone`);
                        assert.equal(saves.length, before);
                    }
                }
            }
            assert.ok(refused > 0);
        });
    }

    test('"Abort and restore" of a run that has saved nothing: its record stays while the other profile is changed', async () => {
        const s = await onSafety();
        flip(s.fc, SERVO_RULE, 2, 4);
        assert.match(await s.abort(), MIXED);
        s.fc.before = () => {};
        s.said.length = 0;
        assert.match(await s.leave(), MIXED);
        assert.deepEqual([s.said, s.fc.saves.length, !!s.store.runs], [[], 0, true]);
        const again = await reconnect(s);
        assert.match(await again.abort(), MIXED);
        s.fc.powerCycle();
        const third = await reconnect(s);
        assert.equal(await third.abort(), null);
        assert.deepEqual([s.fc.ram.p, s.store.runs], [[FOUR, HOVER], null]);
    });

    // yaw 0.047 comes back as 0.046 (tests/helpers/firmwareMotor.mjs)
    test('motor values that the firmware answers one thousandth lower are no difference; two are', async () => {
        const own = withMotors(AIRPLANE, motor(1, 0.047), motor(1, -0.05));
        const plan = [motor(1, 0.041), motor(0.9, 0.034), motor(1)].slice(0, 2);
        const s = await onReview({ fc: [own], motors: plan });
        assert.equal(await s.final(), null);
        assert.deepEqual(s.fc.eeprom.p, [withMotors(PROVISIONAL, ...plan), HOVER]);
        assert.equal(await s.abort(), null);
        assert.deepEqual(s.fc.eeprom.p[0].servo, AIRPLANE.servo);
        assert.deepEqual(s.fc.eeprom.p[0].motor.map((m) => m.yaw), [0.046, -0.05]);
        const off = await onReboot({ motors: plan.map((m) => ({ ...m, throttle: m.throttle - 0.1 })) });
        off.fc.before = (code) => { if (code === SERVO_RULE) off.fc.ram.p[0].motor[0].yaw = 0.038; };
        assert.equal(await off.provisional(), names(['motorRules', 1]));
    });
});

describe('an answer that does not come', () => {
    const lose = (fc, name, hook, nth = 1) => { let n = 0; fc[hook] = (code) => { if (code === name && ++n === nth) throw new Error('lost'); }; };

    test('to the mixer settings, or to the read after them: they are in the run\'s own profile, so the next try goes on', async () => {
        for (const [name, nth] of [['MSP2_INAV_SET_MIXER', 1], ['MSP2_INAV_MIXER', 4]]) {
            const s = await onReboot();
            lose(s.fc, name, 'after', nth);
            assert.equal(await s.provisional(), 'lost', name);
            assert.equal(s.W.lastWrite.mixerOpen, null, 'the restore has seen them');
            assert.equal(await s.provisional(), null);
            assert.deepEqual(s.fc.eeprom.p, [PROVISIONAL, HOVER]);
        }
    });

    test('the settings never arrived: with a second profile only a power cycle tells, without one it goes on', async () => {
        for (const single of [false, true]) {
            const s = await onReboot({ fc: [AIRPLANE, HOVER, { single }] });
            let lost = 0;
            s.fc.before = (code) => { if (code === 'MSP2_INAV_SET_MIXER' && lost++ < 1) throw new Error('lost'); };
            assert.equal(await s.provisional(), single ? 'lost' : `lost ${names(['mixer', 2])}`);
            assert.equal(await s.provisional(), single ? null : names(['mixer', 2]));
            assert.equal(s.fc.saves.length, single ? 1 : 0);
        }
    });

    test('late: the time it took is no power cycle', async () => {
        const s = await onReboot();
        flip(s.fc, SERVO_RULE, 2, 4);
        assert.match(await s.provisional(), MIXED);
        s.fc.before = () => {};
        s.fc.after = (code) => { if (code === 'MSP2_INAV_MISC2') mock.timers.tick(10_000); };
        assert.match(await s.abort(), MIXED);
        assert.match(await s.provisional(), MIXED);
    });
});

test('the run\'s own profile shows the mixer settings by now, but the profiles were mixed: no proof, only a power cycle', async () => {
    const s = await onReboot();
    flip(s.fc, 'MSP2_INAV_SET_MIXER', 1);
    assert.match(await s.provisional(), MIXED);
    s.fc.before = () => {};
    s.fc.active = 0;
    s.fc.ram.p[0].preset = PRESET; // set in the Mixer tab, say
    assert.equal(s.fc.ram.p[1].preset, PRESET);
    assert.deepEqual([await s.provisional(), await s.abort(), s.fc.saves.length], [names(['mixer', 2]), names(['mixer', 2]), 0]);
});

describe('after a reconnect', () => {
    test('the FC still powered: what the wizard left in RAM is taken back, armed nothing is written and the page asks', async () => {
        const left = async (armed) => {
            const s = await onReview();
            assert.equal(await s.final(), null);
            s.store.runs.lcTouched = [1];
            assert.equal(s.fc.ram.servo[1].middle, 1520);
            s.fc.log = [];
            return reconnect(s, { armed });
        };
        const again = await left(true);
        assert.deepEqual(again.fc.log.filter((name) => /_SET_|EEPROM/.test(name)), []);
        assert.deepEqual([again.said, again.W.page, again.W.ramDirty], [['[servoWizardArmed]'], 'interrupted', true]);
        assert.ok(again.store.runs, 'the run stays');
        assert.equal(await again.abort(), '[servoWizardArmed]');
        // the ways off the page: "Back to the mixer", and tab change or disconnect
        assert.equal(await again.leave(), '[servoWizardArmed]');
        await new Promise((left) => { again.cleanup(left); });
        assert.deepEqual(again.said.slice(1), ['[servoWizardLeaveRestoring]', '[servoWizardCloseRestoreFailed|[servoWizardArmed]]']);
        assert.deepEqual(again.fc.log.filter((name) => /_SET_|EEPROM/.test(name)), []);
        assert.deepEqual([again.fc.ram.servo[1].middle, again.W.ramDirty], [1520, true]);
        assert.ok(again.store.runs, 'the next connection asks again');
        // a pose is let go all the same
        again.W.pose = { release: async () => { again.said.push('pose'); } };
        assert.equal(await again.leave(), '[servoWizardArmed]');
        assert.equal(again.said.at(-1), 'pose');
        again.W.pose = null;
        again.fc.armed = false;
        again.W.lcTouched = []; // the simulated FC has no logic conditions
        assert.equal(await again.abort(), null);
        assert.deepEqual([again.fc.eeprom.servo[1].middle, again.fc.eeprom.p], [1500, [AIRPLANE, HOVER]]);
        const free = await left(false);
        assert.equal(free.fc.ram.servo[1].middle, 1500);
        assert.deepEqual(free.said, ['[servoWizardRamRestored]', '[servoWizardLogicRestored|1]']);
        // only logic conditions left, the provisional mixer booted: not on to the safety page with them
        for (const [armed, page] of [[true, 'interrupted'], [false, 'safety']]) {
            const s = await onReview();
            s.store.runs.lcTouched = [1];
            assert.equal((await reconnect(s, { armed })).W.page, page);
        }
    });

    test('"Back to the mixer" that fails: the page stays, with its watchdog', async () => {
        const log = [];
        const { leave } = new Function('undoRun', 'startWatchdog', 'hideView', `return { ${part('    leave: async () => {', '\n    },')} };`)(
            async () => { throw new Error('armed'); }, () => log.push('watchdog'), () => log.push('hidden'));
        await assert.rejects(leave(), /armed/);
        assert.deepEqual(log, ['watchdog']);
    });

    const changed = '[servoWizardOtherProfileChanged|2]';

    test('"Continue" and "Abort and restore" without the power cycle: refused, the servos are free', async () => {
        const s = await onReboot();
        flip(s.fc, SERVO_RULE, 2, 4);
        await s.provisional();
        s.fc.before = () => {};
        for (const step of ['resume', 'abort']) {
            const again = await reconnect(s);
            s.fc.ram.servo[2] = servoCfg(1750);
            again.W.session = { pending: true, restore: async () => { s.fc.ram.servo[2] = servoCfg(); return true; } };
            assert.equal(await again[step](), names(['servoRules', 2]), step);
            assert.deepEqual([s.fc.ram.servo[2], s.fc.saves.length, again.W.page], [servoCfg(), 0, 'interrupted']);
        }
    });

    test('after it: "Continue" goes on, the switch is watched there as well', async () => {
        const s = await onReboot();
        flip(s.fc, SERVO_RULE, 2, 4);
        await s.provisional();
        s.fc.before = () => {};
        s.fc.powerCycle();
        const again = await reconnect(s);
        assert.equal(await again.resume(), null);
        assert.equal(again.W.page, 'reboot');
        flip(s.fc, SERVO_RULE, 2, 4);
        assert.match(await again.provisional(), MIXED);
        s.fc.before = () => {};
        s.fc.powerCycle();
        const third = await reconnect(s);
        assert.deepEqual([await third.resume(), await third.provisional()], [null, null]);
        assert.deepEqual(s.fc.eeprom.p, [PROVISIONAL, HOVER]);
    });

    test('the mix saved by something else, then booted: not taken for the pilot\'s, told what to check, once', async () => {
        const s = await onReboot();
        flip(s.fc, SERVO_RULE, 2, 4);
        await s.provisional();
        s.fc.before = () => {};
        assert.equal(s.store.runs.lastWrite.mixed, true);
        const mix = copy(s.fc.ram.p[1]);
        s.fc.eeprom = copy(s.fc.ram); // "Save" in another tab
        s.fc.powerCycle();
        const again = await reconnect(s);
        assert.equal(await again.abort(), maybe(['servoRules', 2]));
        assert.equal(s.fc.saves.length, 0);
        assert.equal(s.store.runs.lastWrite.mixed, false);
        const edited = { ...HOVER, servo: servoSlots(rule(1, 38, 70)) };
        s.fc.ram.p[1] = copy(edited);
        assert.equal(await again.abort(), '[servoWizardOtherProfileChanged|2]', 'a change after that is the pilot\'s');
        s.fc.ram.p[1] = copy(mix);
        assert.equal(await again.abort(), '[servoWizardOtherProfileChanged|2]');
        assert.equal(await again.abort(), null);
        assert.deepEqual(s.fc.ram.p, [AIRPLANE, mix]);
    });

    test('put right by the pilot without a power cycle: goes on, and a later change is the pilot\'s again', async () => {
        const s = await onReboot();
        flip(s.fc, SERVO_RULE, 2, 4);
        await s.provisional();
        s.fc.before = () => {};
        s.fc.ram.p = copy([AIRPLANE, HOVER]);
        assert.equal(await s.resume(), null);
        assert.equal(s.store.runs.lastWrite.mixed, false);
    });

    test('a run of an earlier version on an FC with one mixer profile: no power cycle for nothing', async () => {
        for (const profile of [true, false]) {
            const s = old(await onReview({ fc: [AIRPLANE, HOVER, { single: true }] }), { profile });
            assert.equal(await (await reconnect(s)).abort(), null, `with its profile: ${profile}`);
            assert.deepEqual(s.fc.eeprom.p[0], AIRPLANE);
        }
    });

    test('the warning after the boot, given while the tab is left (log only): given again on the page', async () => {
        for (const [wizard, warning] of [[true, maybe(['servoRules', 2])], [false, changed]]) {
            const s = await onReboot();
            if (wizard) flip(s.fc, SERVO_RULE, 2, 4);
            else s.fc.before = (code) => { if (code === 'MSP_EEPROM_WRITE') throw new Error('refused'); };
            await s.provisional();
            s.fc.before = () => {};
            if (!wizard) s.fc.ram.p[1].servo[0].rate = 70;
            s.fc.eeprom = copy(s.fc.ram); // "Save" in another tab
            s.fc.powerCycle();
            const again = await reconnect(s);
            Object.assign(again.W, { ramDirty: true, leaving: true });
            assert.equal(await again.leave(), warning);
            again.W.leaving = false;
            const third = await reconnect(s);
            assert.deepEqual([await third.abort(), await third.abort()], [warning, null]);
        }
    });

    test('"Continue" with a slow answer: no reboot that was not there', async () => {
        const s = await onReboot();
        s.fc.powerCycle = () => {};
        assert.equal(await s.provisional(), null);
        s.fc.after = (code) => { if (code === 'MSP2_INAV_MISC2') mock.timers.tick(10_000); };
        assert.equal(await s.resume(), null);
        assert.equal(s.W.page, 'reboot');
    });

    /*
     * Every way out of an interrupted run: up to three clicks, at most one power cycle, three more clicks.
     * "Continue" goes on to the identification, over the reboot page if it has to, and then aborts.
     */
    test('no dead end: old and new run records, one and two mixer profiles, booted or not, "Continue" and "Abort and restore"', async () => {
        const stops = {
            'the provisional mixer refused by the FC': () => async (opts) => {
                const s = await onReboot(opts);
                s.fc.before = (code) => { if (code === 'MSP_EEPROM_WRITE') throw new Error('refused'); };
                await s.provisional();
                return s;
            },
            'the provisional mixer on the FC': () => onReview,
            'the final mixer in RAM': () => async (opts) => { const s = await onReview(opts); assert.equal(await s.final(), null); return s; },
            'cut off within the restore': () => async (opts) => {
                const s = await onReview(opts);
                s.fc.before = (code) => { if (code === SERVO_RULE) throw new Error('lost'); };
                await s.abort();
                return s;
            },
            'a flip within the provisional mixer': (single) => !single && (async (opts) => { const s = await onReboot(opts); flip(s.fc, SERVO_RULE, 2, 4); await s.provisional(); return s; }),
        };
        const record = { new: (s) => s, old, 'old, without its profile': (s) => old(s, { profile: false }) };
        const stuck = [];
        let ran = 0;
        for (const [stop, make] of Object.entries(stops)) for (const kind of Object.keys(record)) for (const single of [false, true]) for (const booted of [false, true]) for (const step of ['resume', 'abort']) {
            if (!make(single)) continue;
            const name = `${stop} | ${kind} | ${single ? 'one profile' : 'two'} | ${booted ? 'booted' : 'not booted'} | ${step}`;
            const s = record[kind](await make(single)({ fc: [AIRPLANE, HOVER, { single }] }));
            s.fc.before = () => {};
            if (booted) s.fc.powerCycle();
            const said = [];
            let done = false;
            for (let cycles = 0; cycles < 2 && !done; cycles++) {
                if (cycles) s.fc.powerCycle();
                let page = await reconnect(s);
                for (let click = 0; click < 3 && !done; click++) {
                    let error = await page[step]();
                    if (error === null && step === 'resume') {
                        if (page.W.page === 'reboot') error = await page.provisional();
                        if (error === null) {
                            if (page.W.page === 'reboot') {
                                page = await reconnect(s);
                                error = await page.resume();
                            }
                            error ??= page.W.page === 'safety' ? await page.abort() : `on page ${page.W.page}`;
                        }
                    }
                    done = error === null;
                    said.push(error);
                }
            }
            ran++;
            if (!done || s.store.runs) stuck.push(`${name}: ${said.join(' ')}`);
            const ends = [AIRPLANE, PROVISIONAL].map((own) => JSON.stringify([own, HOVER]));
            for (const save of [...s.fc.saves, s.fc.eeprom.p]) if (!ends.includes(JSON.stringify(save))) stuck.push(`${name}: saved something else`);
            if (JSON.stringify(s.fc.ram.p) !== ends[0]) stuck.push(`${name}: not as before the run`);
        }
        assert.deepEqual(stuck, []);
        assert.equal(ran, 4 * 3 * 2 * 2 * 2 + 3 * 2 * 2);
    });

    test('the other profile changed by the pilot since: told once, then it stays as it is', async () => {
        const s = await onReview();
        const edited = { ...HOVER, servo: servoSlots(rule(1, 38, 70)) };
        s.fc.eeprom.p[1] = copy(edited);
        s.fc.powerCycle();
        const again = await reconnect(s);
        assert.equal(await again.abort(), changed);
        assert.equal(s.fc.saves.length, 1);
        assert.equal(await again.abort(), null);
        assert.deepEqual(s.fc.eeprom.p, [AIRPLANE, edited]);
        // before the run has written anything it needs no boot for that
        const early = await onReboot();
        early.fc.ram.p[1] = copy(edited);
        assert.deepEqual([await early.provisional(), await early.provisional()], [changed, null]);
        assert.deepEqual(early.fc.eeprom.p, [PROVISIONAL, edited]);
    });

    // As version 1.5.0 and before stored it: no other profile, no time of a write
    const old = (s, { profile = true } = {}) => {
        const { runs } = s.store;
        delete runs.backup.other;
        delete runs.lastWrite;
        if (!profile) delete runs.mixerProfile;
        return s;
    };

    test('a run of an earlier version: nothing is written before a power cycle, then the other profile is taken as saved', async () => {
        for (const step of ['resume', 'abort']) {
            const s = old(await onReview());
            for (let i = 0; i < 2; i++) assert.equal(await (await reconnect(s))[step](), '[servoWizardOtherProfileUnknown]', step);
            assert.equal(s.fc.log.filter((c) => c === SERVO_RULE).length, RULES, 'the provisional mixer only');
            s.fc.powerCycle();
            const again = await reconnect(s);
            assert.equal(await again[step](), null);
            if (step === 'abort') assert.deepEqual(s.fc.eeprom.p, [AIRPLANE, HOVER]);
            else assert.deepEqual(s.store.runs.backup.other, { servoRules: HOVER.servo, motorRules: HOVER.motor });
        }
    });

    test('and without its profile: two airplanes, the provisional mixer tells which one is the run\'s', async () => {
        const s = page(new Fc(AIRPLANE, { ...HOVER, platform: 1 }));
        await s.start();
        await s.provisional();
        old(s, { profile: false });
        assert.equal(await (await reconnect(s)).abort(), '[servoWizardOtherProfileUnknown]');
        s.fc.powerCycle();
        s.fc.active = 1;
        assert.equal(await (await reconnect(s)).abort(), '[servoWizardNoAirplaneProfile]');
        s.fc.active = 0;
        assert.equal(await (await reconnect(s)).abort(), null);
        assert.deepEqual(s.fc.eeprom.p, [AIRPLANE, { ...HOVER, platform: 1 }]);
    });
});

describe('armed: refused before the first write, the servos let go first', () => {
    for (const step of ['abort', 'resume']) {
        test(step === 'abort' ? '"Abort and restore"' : '"Continue"', async () => {
            const s = await reconnect(await onReview());
            const order = [];
            s.fc.armed = true;
            s.fc.before = (code) => order.push(code);
            s.W.session = { pending: true, restore: async () => { order.push('session'); return true; } };
            s.W.pose = { release: async () => { order.push('pose'); } };
            const ram = copy(s.fc.ram);
            const shown = s.W.page;
            assert.equal(await s[step](), '[servoWizardArmed]');
            assert.deepEqual(order, ['session', 'pose', 'MSPV2_INAV_STATUS']);
            assert.deepEqual([s.fc.ram, s.W.page, s.fc.saves.length], [ram, step === 'abort' ? 'interrupted' : shown, 1]);
            // servos that did not take their settings back are told too
            s.W.session.restore = async () => false;
            assert.match(await s[step](), /^\[servoWizardArmed\] \[servoWizardRestoreMismatch\|/);
            // disarmed it goes on
            s.fc.armed = false;
            s.W.session = s.W.pose = null;
            assert.equal(await s[step](), null);
        });
    }

    test('"Apply"', async () => {
        const s = await onReview();
        assert.equal(await s.final(), null);
        const order = [];
        s.fc.armed = true;
        s.fc.before = (code) => order.push(code);
        s.W.pose = { release: async () => { order.push('pose'); } };
        assert.equal(await s.apply(), '[servoWizardArmed]');
        assert.deepEqual(order.filter((code) => /SET_|WRITE|pose/.test(code)), ['pose']);
        s.fc.armed = false;
        assert.equal(await s.apply(), null);
        assert.deepEqual(s.fc.eeprom.p, [FINAL, HOVER]);
    });
});

describe('Throws Wizard: a save while the switch flips (writeDeflections)', () => {
    // by hand: S1's neutral point to 1520, the rates of the rules in slot 1 and 2 to 80 and 60
    const SERVO = { index: 1, min: 1000, max: 2000, middle: 1520, rate: 100 };
    const WRITES = [{ slot: 1, ...rule(2, 0, 80), loaded: 100 }, { slot: 2, ...rule(3, 1, 60), loaded: 100 }];
    const THROWS = { ...AIRPLANE, servo: servoSlots(rule(1, 0, 100), rule(2, 0, 80), rule(3, 1, 60)) };
    const SWITCHED = '[servoDeflectionsProfileSwitched]';
    const mixedText = (list, profile = 1) => `[servoDeflectionsProfilesMixed|${list.map((n) => `[servoWizardPartOfProfile|[servoWizardPart_servoRules]|${n}]`).join(', ')}|${profile}]`;
    const save = (s, { servos = [SERVO], rules = WRITES } = {}) => s.writeDeflections(copy(servos), { 1: servoCfg() }, copy(rules)).then(() => null, (e) => e.message);
    async function opened(own = AIRPLANE, other = HOVER) {
        const s = page(new Fc(own, other));
        await s.load();
        return s;
    }

    test('no flip: saved, the other profile as it was; what is not saved yet in the Mixer tab stays', async () => {
        const s = await opened();
        const motors = mspFc.MOTOR_RULES;
        mspFc.MIXER_CONFIG.platformType = 3;
        mspFc.MOTOR_RULES.get()[0].setThrottle(0.5);
        mspFc.SERVO_RULES.get()[0].setRate(33);
        assert.equal(await save(s, { rules: [] }), null);
        assert.deepEqual([mspFc.MIXER_CONFIG.platformType, mspFc.MOTOR_RULES === motors, motors.get()[0].getThrottle(), mspFc.SERVO_RULES.get()[0].getRate()], [3, true, 0.5, 33]);
        assert.deepEqual([s.fc.eeprom.p, s.fc.eeprom.servo[1].middle, s.said], [[AIRPLANE, HOVER], 1520, ['stored']]);
        assert.equal(await save(s), null);
        assert.deepEqual([s.fc.eeprom.p, s.fc.saves.length], [[THROWS, HOVER], 2]);
    });

    test('a part of other rules is on the FC: neither the Throws Wizard nor a new run starts on it', async () => {
        const s = await opened();
        s.queue.savesHeld = true;
        assert.equal(await save(s), '[mspSaveHeld]');
        assert.equal(await s.start().catch((e) => e.message), '[mspSaveHeld]');
        assert.deepEqual([s.fc.log.filter((c) => c.includes('_SET_')), s.queue.savesHeld], [[], true]);
    });

    test('there and back within the rules: told, nothing saved, no further save before a power cycle, after it all is as before', async () => {
        const s = await opened();
        flip(s.fc, SERVO_RULE, 1, 2);
        assert.equal(await save(s), mixedText([2]));
        s.fc.before = () => {};
        assert.deepEqual([s.fc.saves.length, s.fc.ram.servo[1], s.said], [0, servoCfg(), []]);
        const writes = s.fc.log.filter((c) => c.includes('_SET_')).length;
        assert.equal(await save(s), mixedText([2]));
        assert.equal(await save(s, { rules: [] }), mixedText([2]));
        assert.equal(s.fc.log.filter((c) => c.includes('_SET_')).length, writes, 'refused before the first write');
        // a slow answer is no power cycle
        s.fc.after = (code) => { if (code === 'MSP2_INAV_MISC2') mock.timers.tick(10_000); };
        assert.equal(await save(s), mixedText([2]));
        s.fc.after = () => {};
        s.fc.powerCycle();
        assert.equal(await save(s), null);
        assert.deepEqual([s.fc.eeprom.p, s.fc.saves.length], [[THROWS, HOVER], 1]);
    });

    test('for good, within the rules: the restore does not write into the other profile', async () => {
        const s = await opened();
        flip(s.fc, SERVO_RULE, 2);
        assert.equal(await save(s), mixedText([1, 2]));
        assert.deepEqual([s.fc.saves.length, s.fc.ram.p[1].servo[1], s.fc.ram.p[1].servo[2]], [0, HOVER.servo[1], rule(3, 1, 60)]);
    });

    test('only servo settings, the same for both profiles: a flip mixes nothing, and it is said so; then it saves', async () => {
        const s = await opened();
        flip(s.fc, 'MSP2_INAV_SET_SERVO_CONFIG', 1);
        assert.equal(await save(s, { rules: [] }), SWITCHED);
        assert.deepEqual([s.fc.ram.p, s.fc.ram.servo[1], s.fc.saves.length], [[AIRPLANE, HOVER], servoCfg(), 0]);
        s.fc.before = () => {};
        s.fc.active = 0;
        assert.equal(await save(s, { rules: [] }), null);
    });

    test('the switch moved since the page was loaded: refused before the first write', async () => {
        const s = await opened();
        s.fc.active = 1;
        assert.equal(await save(s), SWITCHED);
        assert.deepEqual([s.fc.ram.p, s.fc.log.filter((c) => c.includes('_SET_'))], [[AIRPLANE, HOVER], []]);
    });

    test('a rule written, its answer and the restore lost: only the page\'s own rates differ, refused until a power cycle all the same', async () => {
        for (const single of [true, false]) {
            const s = page(new Fc(AIRPLANE, HOVER, { single }));
            await s.load();
            s.fc.after = (code) => { if (code === SERVO_RULE) s.fc.before = () => { throw new Error('lost'); }; if (code === SERVO_RULE) throw new Error('lost'); };
            assert.equal(await save(s), 'lost');
            Object.assign(s.fc, { before: () => {}, after: () => {} });
            assert.deepEqual(s.fc.ram.p[0].servo[1].rate, 80);
            // also if the pilot takes that rate back: the page does not send it then
            assert.equal(await save(s, { rules: [] }), '[mspSaveHeld]');
            const reopened = copy(WRITES);
            reopened[0].loaded = 80;
            assert.equal(await save(s, { rules: reopened }), '[mspSaveHeld]');
            assert.equal(s.fc.saves.length, 0);
            s.fc.powerCycle();
            assert.equal(await save(s), null);
            assert.deepEqual(s.fc.eeprom.p, [THROWS, HOVER]);
        }
    });

    test('the same with the other profile active then: that one would be saved too, so refused', async () => {
        const s = await opened();
        s.fc.after = (code) => { if (code === SERVO_RULE) { s.fc.before = () => { throw new Error('lost'); }; throw new Error('lost'); } };
        assert.equal(await save(s), 'lost');
        Object.assign(s.fc, { before: () => {}, after: () => {}, active: 1 });
        assert.equal(await save(s, { rules: [] }), mixedText([1]));
        assert.equal(s.fc.saves.length, 0);
    });

    test('mixed, then a new run without a power cycle: refused, the mix does not become its backup', async () => {
        const s = await opened();
        flip(s.fc, SERVO_RULE, 1, 2);
        assert.equal(await save(s), mixedText([2]));
        s.fc.before = () => {};
        await assert.rejects(s.start(), { message: mixedText([2]) });
        assert.deepEqual([s.W.backup, s.fc.saves.length], [null, 0]);
        s.fc.powerCycle();
        await s.start();
        assert.deepEqual(s.W.backup.other.servoRules, HOVER.servo);
    });

    test('mixed, then a VTOL run: refused before its first profile change would save the mix, told as for an airplane', async () => {
        const s = await opened();
        flip(s.fc, SERVO_RULE, 1, 2);
        assert.equal(await save(s), mixedText([2]));
        s.fc.before = () => {};
        s.ui.events.length = 0;
        const writes = s.fc.log.filter((c) => c.includes('_SET_')).length;
        await assert.rejects(s.VTOL_START['build-next'](), { message: mixedText([2]) });
        assert.deepEqual([s.W.page, s.fc.saves.length, s.ui.events], ['build', 0, [`alert ${mixedText([2])}`]]);
        assert.equal(s.fc.log.filter((c) => c.includes('_SET_')).length, writes, 'nothing written');
        s.fc.powerCycle();
        await s.VTOL_START['build-next']();
        assert.equal(s.W.page, 'reboot');
    });

    test('a save the FC refuses: values back, its own error; the pilot may change the mixer before the next one', async () => {
        const s = await opened();
        s.fc.before = (code) => { if (code === 'MSP_EEPROM_WRITE') throw new Error('refused'); };
        assert.equal(await save(s), 'refused');
        assert.deepEqual([s.fc.ram.p, s.said], [[AIRPLANE, HOVER], ['[servoDeflectionsRestored]']]);
        s.fc.before = () => {};
        const edited = { ...HOVER, servo: servoSlots(rule(1, 38, 70)) };
        s.fc.ram.p[1] = copy(edited);
        assert.equal(await save(s), null);
        assert.deepEqual(s.fc.eeprom.p, [THROWS, edited]);
    });

    // hover with the same servos and inputs as the airplane: only the rates tell them apart
    for (const [name, other] of [['hover', HOVER], ['another airplane', { ...AIRPLANE, servo: servoSlots(rule(1, 0, 90), rule(2, 0, 90), rule(3, 1, 90)) }]]) {
        test(`the switch at every request, back at every later one; the other profile: ${name}`, async () => {
            for (const rules of [WRITES, []]) {
                const plan = [rules.length ? THROWS : AIRPLANE, other];
                const clean = await opened(AIRPLANE, other);
                const from = clean.fc.requests;
                assert.equal(await save(clean, { rules }), null);
                assert.deepEqual(clean.fc.eeprom.p, plan);
                const count = clean.fc.requests - from;
                let refused = 0;
                for (let on = 1; on <= count; on++) {
                    for (let off = on + 1; off <= count + 1; off++) {
                        const s = await opened(AIRPLANE, other);
                        const start = s.fc.requests;
                        const at = `flipped at ${on}, back at ${off}`;
                        s.fc.before = (_, n) => { if (n - start === on) s.fc.active = 1; if (n - start === off) s.fc.active = 0; };
                        const error = await save(s, { rules });
                        for (const p of s.fc.saves) assert.deepEqual(p, plan, at);
                        if (!error) continue;
                        refused++;
                        assert.equal(s.fc.saves.length, 0, at);
                        // no word of a power cycle: both are as before
                        if (error === SWITCHED) assert.deepEqual(s.fc.ram.p, [AIRPLANE, other], at);
                        // the next save, without one: never the mix
                        s.fc.before = () => {};
                        s.fc.active = 0;
                        const mix = JSON.stringify(s.fc.ram.p) !== JSON.stringify([AIRPLANE, other]);
                        // refused exactly if the pilot was told to take the power off
                        const told = error.startsWith('[servoDeflectionsProfilesMixed|');
                        assert.ok(told || !mix, at);
                        assert.equal(await save(s, { rules }) !== null, told, `${at}, again`);
                        for (const p of s.fc.saves) assert.deepEqual(p, plan, `${at}, again`);
                    }
                }
                assert.ok(refused > 0);
            }
        });
    }

    test('the page logs the error: the flip reloads the tab after it', () => {
        assert.match(read('tabs/servoDeflections.js'), /D\.error = errorText\(e\);\s*\/\/[^\n]*\n\s*GUI\.log\(esc\(D\.error\)\);/);
    });

    test('what the pilot reads: saved nothing; mixed: what, the power cycle, nothing saved until then', () => {
        const en = JSON.parse(read('locale/en/messages.json'));
        assert.match(en.servoDeflectionsProfileSwitched.message, /saved nothing/);
        assert.match(en.servoDeflectionsProfilesMixed.message, /^Take USB and battery off.*save nothing in any tab before that.*saved nothing.*mixer profile \$2.*Do not fly.*\$1/);
        // no run: neither of its buttons
        assert.doesNotMatch(en.servoDeflectionsProfilesMixed.message, /Continue|Abort/);
    });
});

describe('a flip while the page writes: no reload of the tab before it is through, the pilot is told before that', () => {
    const en = JSON.parse(read('locale/en/messages.json'));
    const onControl = async () => { const s = await onReview(); await s.final(); return s; };
    const interrupted = async () => { const s = await onSafety(); await s.connect.resume(); return s; };
    const throwsPage = async () => { const s = page(new Fc()); await s.load(); return s; };
    const click = (name) => (s) => s.clickThrough(name);
    const PATHS = [
        ['provisional mixer', onReboot, click('write-provisional')],
        ['final mixer', onReview, click('to-control')],
        ['Apply', onControl, click('apply')],
        ['Abort and restore', onControl, click('abort')],
        ['Continue', interrupted, click('resume')],
        ['back to the mixer', onControl, click('leave')],
        ['leaving the tab', onControl, (s) => new Promise((done) => { s.cleanup(done); })],
        ['Throws Wizard', throwsPage, (s) => s.save()],
    ];
    afterEach(() => interval.remove(POLL));
    const alertsOf = (s) => s.ui.events.filter((e) => e.startsWith('alert'));
    const over = (s, at) => assert.deepEqual([pollPaused(), !!s.GUI.profile_change_held, s.D.working, s.W.working], [false, false, false, false], at);
    async function requestsOf(prepare, run) {
        const clean = await prepare();
        clean.live();
        await run(clean);
        assert.ok(clean.ui.requests > 5);
        assert.deepEqual([alertsOf(clean), clean.ui.events.includes('reload')], [[], false]);
        return clean.ui.requests;
    }

    for (const [name, prepare, run] of PATHS) {
        test(`${name}: the switch at every request`, async () => {
            const count = await requestsOf(prepare, run);
            let told = 0;
            for (let on = 1; on <= count; on++) {
                const s = await prepare();
                const other = copy(s.fc.ram.p[1]);
                s.ui.flipAt = on;
                s.live();
                await run(s);
                const at = `flipped at ${on} of ${count}`;
                assert.ok(!s.ui.events.includes('reload'), `${at}: reloaded while writing`);
                over(s, at);
                const alerts = alertsOf(s);
                const mixed = JSON.stringify(s.fc.ram.p[1]) !== JSON.stringify(other);
                if (mixed) assert.equal(alerts.length, 1, `${at}: rules in the other profile, but no dialog`);
                for (const a of alerts) assert.match(a, name === 'Throws Wizard' ? /^alert \[servoDeflectionsProfilesMixed\|/ : /^alert \[servoWizardProfilesMixed\|/);
                told += alerts.length;
                // the poll goes on, sees the switch and reloads the tab, once
                s.status();
                s.status();
                assert.deepEqual([s.ui.events.filter((e) => e === 'reload').length, s.ui.events.at(-1)], [1, 'reload'], at);
            }
            // "Continue" writes only what both profiles share
            assert.equal(told > 0, name !== 'Continue');
        });

        test(`${name}: an answer lost at every request: the poll goes on, a later change of the profile reloads the tab`, async () => {
            const count = await requestsOf(prepare, run);
            for (let lost = 1; lost <= count; lost++) {
                const s = await prepare();
                s.live();
                s.fc.before = () => { if (s.ui.requests === lost) throw new Error('No answer'); };
                await run(s);
                s.fc.before = () => {};
                over(s, `lost ${lost}`);
                // mixer settings whose answer was lost may be in the other profile (requireOtherProfile)
                if (!s.W.lastWrite?.mixerOpen) assert.deepEqual(alertsOf(s), [], `lost ${lost}: nothing mixed`);
                s.fc.active = 1;
                s.status();
                assert.equal(s.ui.events.at(-1), 'reload');
            }
        });
    }

    test('there and back within the rules: told as well, and no reload: the tab is on its own profile', async () => {
        for (const [, prepare, run] of [PATHS[0], PATHS[1], PATHS[7]]) {
            const s = await prepare();
            s.live();
            flip(s.fc, SERVO_RULE, 1, 2);
            await run(s);
            assert.notDeepEqual(s.fc.ram.p[1], HOVER);
            assert.equal(alertsOf(s).length, 1);
            over(s);
            s.status();
            assert.ok(!s.ui.events.includes('reload'));
        }
    });

    test('a lost write, then the switch while it is taken back: both told in the dialog, nothing saved', async () => {
        const s = await onReboot();
        s.live();
        let n = 0;
        s.fc.before = (code) => {
            if (code !== SERVO_RULE) return;
            n++;
            if (n === 2) throw new Error('lost');
            if (n === 4) s.fc.active = 1;
        };
        await s.clickThrough('write-provisional');
        assert.notDeepEqual(s.fc.ram.p[1], HOVER);
        assert.equal(s.fc.saves.length, 0);
        const alerts = alertsOf(s);
        assert.equal(alerts.length, 1);
        assert.match(alerts[0], /^alert lost \[servoWizardProfilesMixed\|/);
        over(s);
    });

    // "Continue" writes only what both profiles share; leaving, also by "back", puts back what "Abort" does
    for (const [name, prepare, run] of PATHS.filter(([n]) => !['Continue', 'back to the mixer', 'leaving the tab'].includes(n))) {
        test(`${name}: the switch at every request, and one lost at every other: told if anything is in the other profile, else not`, async () => {
            const count = await requestsOf(prepare, run);
            const wrong = [];
            // 'before': the FC never got it; 'after': written, but not answered
            for (const when of ['before', 'after']) for (let on = 1; on <= count; on++) for (let lost = 1; lost <= count; lost++) {
                const s = await prepare();
                const [own, other] = copy(s.fc.ram.p);
                s.ui.flipAt = on;
                s.live();
                s.fc[when] = () => { if (s.ui.requests === lost) throw new Error('No answer'); };
                await run(s);
                const [ownChanged, mixed] = [own, other].map((p, i) => JSON.stringify(s.fc.ram.p[i]) !== JSON.stringify(p));
                const alerts = alertsOf(s);
                // cannot be told apart: mixer settings not answered, the switch within the last check, own rates the Throws Wizard could not put back
                const maybe = s.W.lastWrite?.mixerOpen || (name === 'Throws Wizard' && ownChanged) || alerts[0]?.includes('[servoWizardPart_profile]');
                if (mixed ? alerts.length !== 1 : alerts.length && !maybe) wrong.push([when, on, lost, ...alerts]);
            }
            assert.deepEqual(wrong, []);
        });
    }

    test('mixer settings written into the other profile, not answered, and the switch back again: told', async () => {
        const s = await onControl();
        s.live();
        s.fc.before = (code) => { s.fc.active = +(code === 'MSP2_INAV_SET_MIXER'); };
        s.fc.after = (code) => {
            if (code !== 'MSP2_INAV_SET_MIXER') return;
            s.fc.active = 0;
            throw new Error('No answer');
        };
        await s.clickThrough('abort');
        assert.deepEqual(alertsOf(s), [`alert ${names(['mixer', 2])} No answer`]);
    });

    test('after an error: the page keeps its motor rules, a session is not held up, a change after a boot is the pilot\'s', async () => {
        const failed = async (prepare) => {
            const s = await onControl();
            s.ACTIONS.fails = async () => { throw new Error('No answer'); };
            s.live();
            s.fc.ram.p[1].servo[0] = rule(9, 0, 50);
            prepare(s);
            const own = copy(s.W.ownMotorRules);
            const { requests } = s.ui;
            await s.clickThrough('fails');
            assert.deepEqual(s.W.ownMotorRules, own);
            return [alertsOf(s).length, s.ui.requests > requests];
        };
        assert.deepEqual(await failed((s) => { s.fc.active = 1; }), [1, true]);
        assert.deepEqual(await failed((s) => { s.W.session = { active: true }; }), [0, false]);
        assert.deepEqual(await failed((s) => { s.W.pose = { posed: true }; }), [0, false]);
        assert.deepEqual(await failed((s) => { s.fc.eeprom = copy(s.fc.ram); s.fc.powerCycle(); }), [0, true]);
    });

    test('Throws Wizard: locked until the check after a failed save is through, the page then says what the dialog said', async () => {
        const s = await throwsPage();
        s.live();
        let rules = 0;
        s.fc.before = (code) => {
            if (s.ui.requests > 1) assert.ok(s.D.working && s.D.saving, code);
            if (code !== SERVO_RULE) return;
            rules++;
            s.fc.active = 1;
            if (rules > 1) throw new Error('No answer');
        };
        await s.save();
        const [alert] = alertsOf(s);
        assert.match(alert, /^alert \[servoDeflectionsProfilesMixed\|/);
        assert.deepEqual([s.D.error, s.D.working, s.D.saving], [alert.slice('alert '.length), false, null]);
    });

    test('the dialog itself fails: the pause ends all the same', async () => {
        for (const [, prepare, run] of [PATHS[0], PATHS[7]]) {
            const count = await requestsOf(prepare, run);
            let failed = 0;
            for (let on = 1; on <= count; on++) {
                const s = await prepare();
                s.ui.flipAt = on;
                s.ui.alert = () => { failed++; throw new Error('no window'); };
                s.live();
                await run(s);
                over(s, `flipped at ${on}`);
            }
            assert.ok(failed > 0);
        }
    });

    test('a connection made anew meanwhile keeps its own profiles', async () => {
        const s = await onReboot();
        s.live();
        const fresh = { profile: -1, battery_profile: -1, mixer_profile: -1 };
        s.fc.before = (name) => {
            if (name === SERVO_RULE) mspFc.CONFIG = fresh;
            if (mspFc.CONFIG === fresh) throw new Error('No answer');
        };
        await s.clickThrough('write-provisional');
        assert.equal(mspFc.CONFIG, fresh);
        assert.equal(fresh.mixer_profile, -1);
    });

    test('Throws Wizard: whatever fails, no text names a button of the servo wizard', async () => {
        const english = (k, a) => en[k].message.replace(/\$(\d)/g, (_, i) => a[i - 1]);
        const count = await requestsOf(throwsPage, (s) => s.save());
        const texts = [];
        for (const fail of ['flip', 'lost', 'skew']) {
            for (let at = 1; at <= count; at++) {
                const s = await throwsPage();
                s.ui.text = english;
                if (fail === 'flip') s.ui.flipAt = at;
                if (fail === 'lost') s.fc.before = () => { if (s.ui.requests >= at) throw new Error('No answer'); };
                // the FC takes a rule or a servo setting other than sent
                if (fail === 'skew') s.fc.before = (name, _, d) => { if (s.ui.requests === at && name.startsWith('MSP2_INAV_SET_SERVO')) d[3] ^= 1; };
                s.live();
                await s.save();
                texts.push(s.D.error, ...s.ui.events);
            }
        }
        const all = texts.filter(Boolean).join('\n');
        assert.doesNotMatch(all, /Abort and restore|"Continue"/);
        assert.match(all, /alert Take USB and battery off/);
        assert.match(all, /did not read back as they were sent \(servo mixer\)/);
        assert.match(en.servoDeflectionsMismatch.message, /\$1.*saved nothing.*USB and battery off.*before you save anything or fly/);
    });
});

describe('the parts (js/servoWizardSession.js)', () => {
    test('bootedAfter: the on time tells, also with a clock set back', () => {
        const mark = { uptime: 100, at: 1_000_000 };
        for (const [uptime, at, booted] of [[160, 1_060_000, false], [158, 1_060_000, false], [30, 1_060_000, true], [110, 1_060_000, true], [30, 900_000, true], [110, 900_000, false], [null, 1_060_000, false]]) {
            assert.equal(S.bootedAfter(mark, { uptime, at }), booted, `${uptime} at ${at}`);
        }
        assert.equal(S.bootedAfter(null, { uptime: 1, at: 1 }), false);
    });

    test('servoMixerSlots: both profiles, unused slots too, signed rate and condition; nothing readable: null', () => {
        const fc = new Fc({ ...AIRPLANE, servo: servoSlots(rule(1, 0, -100, 7)) });
        const { own, other } = S.servoMixerSlots(fc.answer(MSPCodes.MSP2_INAV_SERVO_MIXER), RULES);
        assert.deepEqual([own, other], [servoSlots(rule(1, 0, -100, 7)), HOVER.servo]);
        for (const data of [undefined, new DataView(new ArrayBuffer(0)), new DataView(new ArrayBuffer(7))]) assert.deepEqual(S.servoMixerSlots(data, RULES), { own: null, other: null });
    });

    test('profileMismatches: every field of a slot, a rule left behind the last one, a missing other profile', () => {
        const mixer = { platformType: 1, appliedMixerPreset: 14, hasFlaps: false, yawMotorDirection: 0, motorStopOnLow: 0 };
        const now = () => copy({ own: { mixer, servoRules: servoSlots(rule(1, 0, 100)), motorRules: motorSlots(motor(1)) }, other: { servoRules: HOVER.servo, motorRules: HOVER.motor } });
        const planned = { mixer, servoRules: [rule(1, 0, 100)], motorWrites: motorSlots(motor(1)).map((r, index) => ({ index, ...r })) };
        const parts = (change, other = now().other, plan = planned) => { const n = now(); change(n); return S.profileMismatches(n, plan, other).map((p) => `${p.part}${p.other ? 2 : 1}`); };
        assert.deepEqual(parts(() => {}), []);
        for (const key of Object.keys(mixer)) assert.deepEqual(parts((n) => { n.own.mixer[key] = 9; }), ['mixer1'], key);
        for (const key of ['target', 'input', 'rate', 'speed', 'condition']) {
            assert.deepEqual(parts((n) => { n.own.servoRules[0][key] = 5; }), ['servoRules1'], key);
            assert.deepEqual(parts((n) => { n.other.servoRules[4][key] = 5; }), ['servoRules2'], key);
        }
        for (const key of ['throttle', 'roll', 'pitch', 'yaw']) {
            assert.deepEqual(parts((n) => { n.own.motorRules[0][key] = 0.5; }), ['motorRules1'], key);
            assert.deepEqual(parts((n) => { n.other.motorRules[1][key] = 0.5; }), ['motorRules2'], key);
        }
        assert.deepEqual(parts((n) => { n.own.servoRules[3] = rule(4, 1, 50); }), ['servoRules1']);
        assert.deepEqual(parts((n) => { n.own.motorRules[1] = motor(1); }), ['motorRules1']);
        assert.deepEqual(parts(() => {}, undefined, null), []);
        assert.deepEqual(S.profileMismatches(now(), planned, undefined).map((p) => p.part), ['servoRules', 'motorRules']);
        assert.deepEqual(parts((n) => { n.own.servoRules = []; n.own.mixer = {}; }, now().other, null), [], 'only the other profile asked');
    });
});

describe('what the pilot reads', () => {
    const en = JSON.parse(read('locale/en/messages.json'));

    test('no "nothing was written" where something may have been: nothing is saved, and which profile to switch to', () => {
        for (const key of ['servoWizardOtherMixerProfile', 'servoWizardNoAirplaneProfile']) {
            assert.doesNotMatch(en[key].message, /written/);
            assert.match(en[key].message, /saved nothing.*Switch back/);
        }
    });

    test('mixed profiles: what differs, that nothing is saved, the power cycle, the profile, not to fly', () => {
        assert.match(en.servoWizardProfilesMixed.message, /^Take USB and battery off.*save nothing in any tab before that.*saved nothing.*saved last.*mixer profile \$2.*Do not fly.*\$1/);
        for (const button of ['servoWizardResume', 'servoWizardAbortRestore']) {
            assert.ok(en.servoWizardProfilesMixed.message.includes(`"${en[button].message}"`));
        }
        assert.match(en.servoWizardCloseRestoreFailed.message, /Save nothing in any tab, and do not fly.*Disarm.*Abort and restore.*save by itself.*\$1/);
        assert.match(en.servoWizardOtherProfileMaybeMixed.message, /Check this in the Mixer tab before you fly: \$1.*not certain.*saved in another tab.*click again/);
        assert.match(en.servoWizardOtherProfileUnknown.message, /earlier version.*saved nothing.*USB and battery/);
        assert.match(en.servoWizardOtherProfileChanged.message, /\$1 has changed.*click again/);
    });

    test('every new text is there', () => {
        for (const key of ['servoWizardProfilesMixed', 'servoWizardOtherProfileMaybeMixed', 'servoDeflectionsProfilesMixed', 'servoWizardPartOfProfile', 'servoWizardOtherProfileChanged', 'servoWizardOtherProfileUnknown', 'servoWizardServosReboot', 'servoWizardApplyTuning']) {
            assert.ok(en[key]?.message, key);
        }
    });

    test('the reboot page says that the servos move, as the VTOL page does; not without a servo', () => {
        const html = (servoCount, vtol) => {
            const env = { W: { gen: { servoCount } }, isVtol: () => vtol, warningP: (x) => `<w>${x}</w>`, t: (k) => k, button: () => '', abortButton: () => '', rebootFrees: () => null, freedText: () => '', outputWanted: () => false, rebootAsks: () => false,
                propRow: () => '', lostMotorsNote: () => '', motorPlanFor: () => ({ write: false }), provisionalReady: () => true, cliBlock: () => '' };
            return new Function(...Object.keys(env), `${part('function rebootHtml(', '\n}')}; return rebootHtml('', []);`)(...Object.values(env)).match(/<w>.*?<\/w>/g);
        };
        assert.deepEqual([html(4, false), html(0, false), html(4, true)], [['<w>servoWizardServosReboot</w>'], null, ['<w>servoWizardVtolPropsReboot</w>']]);
        assert.ok(en.servoWizardVtolPropsReboot.message.startsWith(en.servoWizardServosReboot.message.slice(0, -1)));
    });

    test('the Apply page says that it sets flight values, with the kind "Apply" sets them for', () => {
        const html = (build) => {
            const env = { ...G, W: { build, gen: { build: {} }, mixer: { servos: [], rules: [] }, lc: null, motorSlots: 0 }, fixedWingKind, t: (k, a = []) => `[${[k, ...a].join('|')}]`, noteP: (x) => `<n>${x}</n>`, isTwin: () => false,
                lostMotorsNote: () => '', twinWarning: () => '', compensationNotes: () => '', button: () => '', abortButton: () => '', cliBlock: () => '', mixerSetLines: () => [], WIZARD_HAS_FLAPS: false };
            return new Function(...Object.keys(env), `${part('function tuningKind(', '\n}')}\n${part('function contentApply(', '\n}')}; return contentApply();`)(...Object.values(env)).match(/<n>\[servoWizardApplyTuning.*?<\/n>/g);
        };
        assert.deepEqual(html(G.normalizeBuild({ tail: 'conventional', ailerons: 1 })), ['<n>[servoWizardApplyTuning|[fixedWingKind_tail]]</n>']);
        assert.deepEqual(html(G.normalizeBuild({ tail: 'none', ailerons: 1 })), ['<n>[servoWizardApplyTuning|[fixedWingKind_wing]]</n>']);
        assert.match(part('    apply: async () => {', '\n    },'), /const kind = tuningKind\(\);\s*try \{\s*await applyTuning\(kind\);/);
        assert.match(en.servoWizardApplyTuning.message, /all three control profiles/);
    });
});
