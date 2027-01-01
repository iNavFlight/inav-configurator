#!/usr/bin/env node
/**
 * Regression tests for the defaults dialog when the FC refuses a servo mixer rule
 * while a preset with a mixer is being applied.
 *
 * Bug: mspHelper.sendServoMixer()'s onRefused callback only closed the modal, leaving
 * the FC with the preset's profiles selected and applied_defaults already set (so the
 * dialog would never be offered again).
 *
 * Fix under test: privateScope.abandonPreset() re-selects the previous control and battery
 * profiles, writes applied_defaults = 0, and only then closes the modal, resumes
 * periodicStatusUpdater and shows the dialog again. finalize (EEPROM save / reboot)
 * must not be reached.
 *
 * The REAL js/defaults_dialog.js and js/msp/MSPchainer.js / MSPCodes.js run; static imports of
 * the dialog are replaced with stubs. privateScope is not reachable, so the test drives
 * the public entry point: init() -> render() -> the preset's click handler.
 *
 * DEFAULTS_DIALOG_SRC (repo-relative path) lets the test be pointed at another copy of the
 * source, e.g. the pre-change version, to prove the assertions are not vacuous.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { makeHarness } from './helpers/harness.mjs';

const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'defaults-dialog-servo-refused.test.mjs', 'defaults-dialog-refused-');

const STATIC_IMPORT = /^import\s+(?:\*\s+as\s+(\w+)|(\{[^}]*\})|(\w+))\s+from\s+'([^']+)';?[ \t]*$/gm;

const { default: MSPChainerClass } = await import(pathToFileURL(join(repoRoot, 'js/msp/MSPchainer.js')).href);
const { default: MSPCodes } = await import(pathToFileURL(join(repoRoot, 'js/msp/MSPCodes.js')).href);

const craftName = await import(pathToFileURL(join(repoRoot, 'js/craftName.js')).href);

// ---- recording stubs -------------------------------------------------------------------
const events = [];           // ordered log of everything observable
const state = { refuse: false, profile: '1', battery: '2', clickHandler: null, appliedDefaults: 0, craftName: 'PLANE', nameAnswer: () => ({ error: false }) };
const presetData = [{
    id: 1,
    title: 'Test plane',
    reboot: true,
    settings: [
        { key: 'applied_defaults', value: 1 },
        { key: 'ctl_setting', value: 10 },
        { key: 'bat_setting', value: 20 },
    ],
    mixerToApply: 7,
}];

function chainable(extra = {}) {
    const el = { ...extra };
    for (const m of ['html', 'addClass', 'toggleClass', 'appendTo', 'text', 'off', 'trigger']) el[m] = () => el;
    el.val = () => state.craftName;   // the craft name field
    el.find = () => chainable();
    el.data = (k, v) => (v === undefined ? el._data?.[k] : ((el._data ??= {})[k] = v, el));
    el.on = (ev, fn) => { if (ev === 'click') state.clickHandler = fn; return el; };
    el.show = () => { events.push('container.show'); return el; };
    el.hide = () => { events.push('container.hide'); return el; };
    return el;
}
globalThis.$ = (sel) => {
    if (sel === '#profilechange') return { val: () => state.profile };
    if (sel === '#batteryprofilechange') return { val: () => state.battery };
    if (sel === '#defaults-wrapper') return chainable();
    if (typeof sel === 'object') return { data: () => 0 };
    return chainable();
};

const send = (code, data, _x, cb) => {
    events.push(`msp:${code}:${JSON.stringify(data)}`);
    cb?.();
};
const stubs = {
    './../js/gui': { log() {}, tab_switch_cleanup: (cb) => cb(), handleReconnect() {} },
    './fc': {
        CONFIG: {},
        isControlProfileParameter: (k) => k === 'ctl_setting',
        isBatteryProfileParameter: (k) => k === 'bat_setting',
        MIXER_CONFIG: {},
        SERVO_RULES: { cleanup() {}, inflate() {} },
        MOTOR_RULES: { cleanup() {}, inflate() {} },
    },
    './msp': { send_message: send, promise: async (code, data) => { events.push(`msp:${code}:${JSON.stringify(data)}`); return state.nameAnswer(); } },
    './craftName': craftName,
    './dialog': { alert: (text) => events.push(`alert:${text}`) },
    './../js/msp/MSPCodes': MSPCodes,
    './msp/MSPHelper': {
        getSetting: async () => ({ value: state.appliedDefaults }),
        loadFeatures: (cb) => cb(),
        setSetting: (k, v, cb) => { events.push(`set:${k}=${v}`); cb?.(); },
        saveMixerConfig: (cb) => { events.push('saveMixerConfig'); cb(); },
        sendServoMixer: (ok, refused) => {
            events.push('sendServoMixer');
            if (state.refuse) refused(); else ok();
        },
        sendMotorMixer: (cb) => { events.push('sendMotorMixer'); cb(); },
        saveToEeprom: (cb) => { events.push('saveToEeprom'); cb(); },
    },
    './msp/MSPchainer': MSPChainerClass,
    './feature_framework': { reset() {}, set() {}, unset() {}, execute: (cb) => cb() },
    './periodicStatusUpdater': {
        updateCraftName() {},
        stop: () => events.push('updater.stop'),
        resume: () => events.push('updater.resume'),
    },
    './model': { mixer: {
        getById: () => ({ platform: 1 }),
        loadServoRules() {}, loadMotorRules() {},
    } },
    'jbox': class {
        open() { events.push('modal.open'); return this; }
        close() { events.push('modal.close'); }
    },
    './localization': { getMessage: (k) => k },
    './defaults_dialog_entries.js': presetData,
    './settings.js': {},
    './wizard_ui_bindings': {},
    './wizard_save_framework': {},
};
globalThis.__defaultsDialogStubs = stubs;

const srcRel = process.env.DEFAULTS_DIALOG_SRC || 'js/defaults_dialog.js';
const dialogUrl = rewriteAndWrite(srcRel, [
    [STATIC_IMPORT, (_m, ns, named, def, spec) =>
        `const ${ns || named || def} = globalThis.__defaultsDialogStubs[${JSON.stringify(spec)}];`,
    'static imports'],
], 'defaults_dialog');
const { default: defaultsDialog } = await import(dialogUrl);

test('harness stubs every static import and resolves every stub', () => {
    const rewritten = readFileSync(fileURLToPath(dialogUrl), 'utf8');
    assert.doesNotMatch(rewritten, /^import\s/m);
    for (const m of rewritten.matchAll(/__defaultsDialogStubs\["([^"]+)"\]/g)) {
        assert.ok(stubs[m[1]] !== undefined, `no stub for ${m[1]}`);
    }
});

async function applyPreset({ refuse }) {
    events.length = 0;
    state.refuse = refuse;
    state.clickHandler = null;
    await defaultsDialog.init();
    assert.ok(state.clickHandler, 'init() should render a clickable preset');
    state.clickHandler({ currentTarget: {}, preventDefault() {} });
    await new Promise(setImmediate); // the craft name is written before the preset
}

const selectSetting = (p) => `msp:${MSPCodes.MSP_SELECT_SETTING}:[${p}]`;
const selectBattery = (p) => `msp:${MSPCodes.MSP2_INAV_SELECT_BATTERY_PROFILE}:[${p}]`;

test('refused servo mixer: previous profiles restored, applied_defaults cleared, dialog restored', async () => {
    await applyPreset({ refuse: true });
    const tail = events.slice(events.indexOf('sendServoMixer') + 1);

    assert.deepEqual(tail, [
        selectSetting(1),
        selectBattery(2),
        'set:applied_defaults=0',
        'modal.close',
        'updater.resume',
        'container.show',
    ]);
});

test('refused servo mixer: never reaches finalize (no motor mixer, EEPROM save or reboot)', async () => {
    await applyPreset({ refuse: true });
    assert.ok(events.includes('sendServoMixer'), 'precondition: servo mixer step was reached');
    assert.ok(!events.includes('sendMotorMixer'));
    assert.ok(!events.includes('saveToEeprom'));
    assert.ok(!events.includes(`msp:${MSPCodes.MSP_SET_REBOOT}:false`));
});

test('refused servo mixer: the dialog that comes back takes the next click', async () => {
    await applyPreset({ refuse: true });
    events.length = 0;
    state.clickHandler({ currentTarget: {}, preventDefault() {} });
    await new Promise(setImmediate);
    assert.ok(events.includes('sendServoMixer'));
});

test('refused servo mixer: restores whatever profiles were selected before', async () => {
    state.profile = '0'; state.battery = '1';
    try {
        await applyPreset({ refuse: true });
        const tail = events.slice(events.indexOf('sendServoMixer') + 1);
        assert.equal(tail[0], selectSetting(0));
        assert.equal(tail[1], selectBattery(1));
    } finally {
        state.profile = '1'; state.battery = '2';
    }
});

test('craft name: written before the preset; left empty or unchanged, the FC keeps its name and the preset is applied all the same', async () => {
    const { CONFIG } = stubs['./fc'];
    const names = () => events.filter((e) => e.startsWith(`msp:${MSPCodes.MSP_SET_NAME}:`));
    try {
        CONFIG.name = 'OLD';
        await applyPreset({ refuse: false });
        assert.deepEqual(names(), [`msp:${MSPCodes.MSP_SET_NAME}:[80,76,65,78,69]`], 'PLANE');
        assert.ok(events.indexOf(names()[0]) < events.indexOf('sendServoMixer'));
        assert.equal(CONFIG.name, 'PLANE');
        // [name on the FC, field]: empty, then as the dialog fills it in
        for (const [name, field] of [['OLD', ''], ['OLD', '   '], ['OLD', 'OLD'], ['Asw 28', 'ASW 28'],
            ['ABCDEFGHIJKLMNOP', 'ABCDEFGHIJKLMNO']]) {
            CONFIG.name = name;
            state.craftName = field;
            await applyPreset({ refuse: false });
            assert.deepEqual(names(), [], `${name}, field "${field}"`);
            assert.equal(CONFIG.name, name);
            assert.ok(events.includes('saveToEeprom'));
        }
    } finally {
        state.craftName = 'PLANE';
    }
});

test('craft name not taken by the FC: said, no preset, the next click tries again; a second click meanwhile does nothing', async () => {
    const { CONFIG } = stubs['./fc'];
    const { nameAnswer } = state;
    try {
        for (const answer of [() => ({ error: true }), () => false, () => { throw new Error('refused'); }]) {
            CONFIG.name = 'OLD';
            state.nameAnswer = answer;
            await applyPreset({ refuse: false });
            assert.deepEqual(events.slice(-2), [`msp:${MSPCodes.MSP_SET_NAME}:[80,76,65,78,69]`, 'alert:defaultsDialogCraftNameFailed']);
            assert.equal(CONFIG.name, 'OLD');
        }
        state.nameAnswer = nameAnswer;
        for (let i = 0; i < 2; i++) state.clickHandler({ currentTarget: {}, preventDefault() {} });
        await new Promise(setImmediate);
        assert.equal(events.filter((e) => e === 'sendServoMixer').length, 1);
    } finally {
        state.nameAnswer = nameAnswer;
    }
});

test('successful servo mixer: reaches finalize and does not run the abandon steps', async () => {
    await applyPreset({ refuse: false });
    const tail = events.slice(events.indexOf('sendServoMixer') + 1);

    assert.ok(tail.includes('sendMotorMixer'));
    assert.ok(tail.includes('saveToEeprom'), 'finalize should save to EEPROM');
    assert.ok(!events.includes('set:applied_defaults=0'), 'abandonPreset must not run');
    assert.ok(!events.includes('modal.close') || events.indexOf('modal.close') > events.indexOf('saveToEeprom'),
        'modal must not be closed by an abandon path before the save');
    assert.ok(!tail.includes('container.show'), 'dialog must stay hidden on success');
    // the normal chain restores the previous profiles right before saving
    assert.ok(tail.indexOf(selectSetting(1)) < tail.indexOf('saveToEeprom'));
});
