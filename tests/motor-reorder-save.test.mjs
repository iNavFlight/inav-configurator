#!/usr/bin/env node
/**
 * The motor reorder dialog at work: which motors it makes the FC twitch, and what the FC holds after
 * saving when a request is refused, given up or not answered, when the link is lost, the FC armed or the
 * mixer profile switched meanwhile. A craft with one motor rule on two outputs can flip at take-off, so
 * only the complete new order may be saved.
 *
 * js/motorReorderOutputs.js and js/motorReorderDialog.js over the real MSP stack (queue, retries,
 * decoder) against a simulated FC with two mixer profiles, RAM and EEPROM. Time is simulated, the
 * page is a stub that keeps the click handlers.
 * Firmware (fc_msp.c): writes go to the active mixer profile, reads answer it first, then the other
 * one; the EEPROM write saves both and is refused while armed.
 */

import { test, describe, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { dataModule } from './helpers/dataModule.mjs';
import { makeHarness } from './helpers/harness.mjs';
import { makeMspLoader } from './helpers/mspHelperLoader.mjs';
import { cut, read } from './helpers/cut.mjs';
import { motorRuleWireValues, REORDER_REASON } from '../js/motorReorder.js';
import { getMotorPositions } from '../js/motorPositions.js';

mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.UTC(2026, 0, 1) });

const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'motor-reorder-save.test.mjs', 'motor-reorder-save-');
const { urls, realModuleUrl, loadMspHelper } = makeMspLoader(repoRoot, rewriteAndWrite);

const env = globalThis.__motorReorderSave = { FC: {}, GUI: {}, alerts: [], closed: 0 };
const stub = (name) => dataModule(`export default globalThis.__motorReorderSave.${name};`);
// Like jBox: a disabled modal neither opens nor closes
env.jBox = class {
    constructor(type, options) { this.options = options; env.modal = this; }
    open() { this.isOpen = true; this.options.onOpen(); return this; }
    close() { if (this.isOpen && !this.disabled) { this.isOpen = false; this.options.onClose(); } return this; }
    disable() { this.disabled = true; return this; }
    enable() { this.disabled = false; return this; }
    destroy() { this.close(); this.isOpen = false; }
};

const urlOf = { helpers: realModuleUrl('js/helpers.js'), servoMixRule: realModuleUrl('js/servoMixRule.js') };
const load = (name) => {
    urlOf[name] = rewriteAndWrite(`js/${name}.js`, [[/from '(?:\.\/)?([^']+)'/g, (_, spec) => {
        assert.ok(urlOf[spec], `${name}.js imports ${spec}`);
        return `from '${urlOf[spec]}'`;
    }, 'imports']], name);
    return import(urlOf[name]);
};
await load('motorMixRule');
const { default: MotorMixerRuleCollection } = await load('motorMixerRuleCollection');
const { mixer, PLATFORM } = await load('model');
Object.assign(urlOf, {
    msp: urls.msp, 'msp/MSPCodes': urls.mspCodes, data_storage: urls.configurator,
    gui: stub('GUI'), fc: stub('FC'), jbox: stub('jBox'),
    localization: dataModule('export default { getMessage: (key, values = []) => [key, ...values].join(" "), localize() {} };'),
    dialog: dataModule('export default { alert: (text) => globalThis.__motorReorderSave.alerts.push(text) };'),
    'motorReorderDialog.html?raw': dataModule("export default '';"),
    bitHelper: realModuleUrl('js/bitHelper.js'),
    motorReorder: realModuleUrl('js/motorReorder.js'), motorPositions: realModuleUrl('js/motorPositions.js'),
    motorTwitch: realModuleUrl('js/motorTwitch.js'),
    // a VTOL's picture and save (tabs/vtolReorder.js): env.vtol
    '../tabs/vtolReorder': dataModule(`const env = globalThis.__motorReorderSave;
export const vtolReorderAvailability = (...a) => env.vtol.availability(...a), vtolReorderSource = () => env.vtol.source();`),
});
env.stored = {};
urlOf.store = dataModule(`const { stored } = globalThis.__motorReorderSave; const copy = (x) => JSON.parse(JSON.stringify(x));
export default { get: (key, none) => copy(stored[key] ?? none), set: (key, value) => { stored[key] = copy(value); } };`);
urlOf.serial_queue = urls.mspQueue;
await load('heldSaves');
await load('motorTwitchMsp');
urlOf['msp/MSPHelper'] = loadMspHelper({ GUI: urlOf.gui, FC: urlOf.fc, i18n: urlOf.localization, BitHelper: urlOf.bitHelper, MotorMixRule: urlOf.motorMixRule });

const [MSP, MSPCodes, mspHelper, mspQueue, dedup, CONFIGURATOR] = (await Promise.all(
    [urls.msp, urls.mspCodes, urlOf['msp/MSPHelper'], urls.mspQueue, urls.dedup, urls.configurator].map(url => import(url)))).map(m => m.default);
MSP.init();
mspHelper.init();

// The page: $(selector) keeps handlers by selector and event, texts and the last toggled class by selector
const page = { handlers: {}, texts: {}, checked: {}, toggled: {} };
globalThis.document = 'document';
globalThis.$ = (selector) => new Proxy({}, {
    get: (_, method) => {
        const self = globalThis.$(selector);
        switch (method) {
            case 'on': return (event, ...rest) => { page.handlers[`${selector} ${event}`] = rest.at(-1); return self; };
            case 'is': return () => page.checked[selector];
            case 'prop': return (name, value) => { page[name][selector] = value; return self; };
            case 'hasClass': return () => false;
            case 'attr': return (name, value) => (value === undefined && name === 'data-position' ? selector.position : self);
            case 'toggleClass': return (name, on) => { page.toggled[selector] = on && name; return self; };
            case 'text': return (text) => { page.texts[selector] = text; return self; };
            case 'find': return () => self;
            default: return () => self;
        }
    },
});
const fire = (selector, event = 'click', target = selector, detail = 1) =>
    page.handlers[`${selector} ${event}`].call(target, { detail, preventDefault() {} });
const secondClick = (selector) => fire(selector, 'click', selector, 2);
// Returns whether the key is kept from the page
function press(key) {
    let kept = false;
    page.handlers['document keydown.motorReorder']({ key, preventDefault() { kept = true; } });
    return kept;
}

const { default: reorderDialog } = await load('motorReorderDialog');
const { default: outputs } = await load('motorReorderOutputs');
const { checkHeldSaves } = await import(urlOf.heldSaves);

const NAMES = Object.fromEntries(Object.entries(MSPCodes).map(([name, code]) => [code, name]));
const WRITE = 'MSP2_COMMON_SET_MOTOR_MIXER';
const READ = 'MSP2_COMMON_MOTOR_MIXER';
const START = 'MSP2_INAV_MOTOR_WIZARD_START';
const STOP = 'MSP2_INAV_MOTOR_WIZARD_STOP';
const copy = (x) => JSON.parse(JSON.stringify(x));

// The FC keeps float32 (U16 / 1000 - 2) and drops the fraction on the way back
const f32 = Math.fround;
const answered = (word) => Math.trunc(f32(f32(f32(f32(word / 1000) - 2) + 2) * 1000));

// Quad X (js/model.js) as wire values by hand: throttle, roll, pitch, yaw; the fifth slot is unused
const REAR_R = [3000, 1000, 3000, 1000];
const FRONT_R = [3000, 1000, 1000, 3000];
const REAR_L = [3000, 3000, 3000, 3000];
const FRONT_L = [3000, 3000, 1000, 1000];
const NONE = [2000, 2000, 2000, 2000];
const OLD = [REAR_R, FRONT_R, REAR_L, FRONT_L, NONE];
const EMPTY = [NONE, NONE, NONE, NONE, NONE];
// Clicked: output 1 sits front left, 2 rear right, 3 front right, 4 rear left
const CLICKS = [3, 0, 1, 2];
const NEW = [FRONT_L, REAR_R, FRONT_R, REAR_L, NONE];

class SimulatedFc {
    constructor(rules = OLD, preset = 3, platform = PLATFORM.MULTIROTOR) {
        this.ram = copy([rules, rules.map(() => NONE)]);    // both mixer profiles
        this.eeprom = copy(this.ram);
        Object.assign(this, { preset, platform, active: 0, armed: false, saves: 0, writes: 0, twitches: [], fault: () => {} });
    }
    // Payload of the reply, null: refused, undefined: none
    reply(name, data) {
        if (name === WRITE) this.writes++;
        if (name === START) this.twitches.push(data[0]);
        if (name === STOP) this.twitches.push('stop');
        const fault = this.fault(name);
        if (fault === 'silent') return undefined;
        if (fault === 'refused') return null;
        switch (name) {
            case START: case STOP: return [];
            case 'MSPV2_INAV_STATUS': return [...new Array(9).fill(0), this.armed ? 1 << 2 : 0, 0, 0, 0, ...new Array(8).fill(0), this.active];
            case 'MSP2_INAV_MISC2': return [this.uptime & 0xFF, this.uptime >> 8, 0, 0];
            case 'MSP2_INAV_MIXER': return [0, 0, 0, this.platform, 0, this.preset, 0, this.ram[0].length, 0];
            case READ: return [this.ram[this.active], this.ram[1 - this.active]].flat(2).map(answered).flatMap(word => [word & 0xFF, word >> 8]);
            case WRITE:
                if (fault !== 'ignored') this.ram[this.active][data[0]] = [1, 3, 5, 7].map(at => data[at] | data[at + 1] << 8);
                return [];
            case 'MSP_EEPROM_WRITE':
                if (this.armed) return null;
                this.eeprom = copy(this.ram);
                this.saves++;
                return fault === 'reply lost' ? undefined : [];
            default: throw new Error(`simulated FC: ${name}`);
        }
    }
}

function dropRequests() {
    MSP.callbacks_cleanup();
    mspQueue.flush();
    mspQueue.freeHardLock();
    mspQueue.freeSoftLock();
    dedup.flush();
}

// Tab clicks and the Disconnect button, also when the port is gone: js/configurator_main.js, js/serial_backend.js
function leaveTab() {
    if (env.GUI.connect_lock) return;
    dropRequests();
    outputs.cleanup();
}
function disconnect() {
    if (env.GUI.connect_lock) return;
    leaveTab();
    env.connected = false;
}

const crc = (sum, bytes) => bytes.reduce((c, byte) => MSP._crc8_dvb_s2(c, byte), sum);
function connect(fc) {
    env.connected = true;
    CONFIGURATOR.connectionValid = true;
    CONFIGURATOR.connection = {
        getTimeout: () => 3000,
        abort: disconnect,
        send(buffer, sent) {
            const frame = new Uint8Array(buffer);
            const code = frame[4] | frame[5] << 8;
            const payload = env.connected ? fc.reply(NAMES[code], frame.slice(8, -1)) : undefined;
            sent?.({ bytesSent: buffer.byteLength });
            if (payload === undefined) return;
            const body = [0, code & 0xFF, code >> 8, payload?.length ?? 0, 0, ...(payload ?? [])];
            const bytes = Uint8Array.from([0x24, 0x58, (payload ? '>' : '!').charCodeAt(0), ...body, crc(0, body)]);
            setTimeout(() => MSP.read({ data: bytes.buffer }), fc.delay?.(NAMES[code]) ?? 1);
        },
    };
}

async function until(done, limit = 120_000) {
    for (let ms = 0; ms < limit && !done(); ms += 10) {
        mock.timers.tick(10);
        await new Promise(setImmediate);
    }
}

// The Outputs tab loads, then a click on "Reorder motors": does the dialog open?
async function opens() {
    let loaded = false;
    outputs.probeFirmware(() => mspHelper.loadMixerConfig(() => mspHelper.loadMotorMixRules(() => { loaded = true; })));
    await until(() => loaded);
    assert.ok(loaded, 'the tab loads');
    outputs.init({ isArmed: () => false, motorDirectionInverted: () => 0, onOpen() {}, onClose() { env.closed++; } });
    fire('#motor-reorder-open');
    return outputs.isOpen();
}

const wait = (ms) => until(() => false, ms);
function start() {
    page.checked['#motor-reorder-props-off'] = true;
    fire('#motor-reorder-start');
}
const click = (position) => fire('#motor-reorder-frame', 'click', { position });

// Clicks every motor, then goes through the rotation check
function locateAll(clicks) {
    clicks.forEach(click);
    fire('#motor-reorder-rotation');
    for (let i = 1; i < clicks.length; i++) fire('#motor-reorder-next');
}

// The Outputs tab with the dialog open and ready to save. save() returns how it ended:
// 'saved', the message in the dialog or, with the dialog gone, null; 'hangs' after two minutes
async function opened(clicks = CLICKS, ...fcArgs) {
    const fc = new SimulatedFc(...fcArgs);
    connect(fc);
    assert.ok(await opens(), 'the dialog opens');
    start();
    locateAll(clicks);
    await wait(200);
    page.texts = {};
    return {
        fc,
        async save() {
            page.texts['#motor-reorder-error strong'] = '';
            fire('#motor-reorder-save');
            await until(() => env.rebooted || page.texts['#motor-reorder-error strong'] || (!outputs.isOpen() && env.alerts.length));
            if (env.rebooted) return 'saved';
            return page.texts['#motor-reorder-error strong'] || (outputs.isOpen() ? 'hangs' : null);
        },
    };
}

const atWrite = (fc, nth, fault) => { fc.fault = (name) => (name === WRITE && fc.writes === nth ? fault() : undefined); };
const RESTORED = 'motorReorderRestored';

function assertOldRules(fc) {
    assert.deepEqual([fc.saves, fc.eeprom], [0, [OLD, EMPTY]], 'nothing saved');
    assert.deepEqual(fc.ram, [OLD, EMPTY], 'the old rules are in the FC');
    assert.deepEqual(env.alerts, []);
    assert.equal(env.GUI.connect_lock, false);
}

// Unknown rules in the FC: told in a window of its own, and disconnected so that no tab can save them
function assertPowerOff(fc) {
    assert.deepEqual([fc.saves, fc.eeprom], [0, [OLD, EMPTY]], 'nothing saved');
    assert.deepEqual(env.alerts, ['motorReorderPowerOff']);
    assert.deepEqual([env.connected, outputs.isOpen(), env.GUI.connect_lock], [false, false, false]);
}

beforeEach(() => {
    env.GUI.connect_lock = false;
    env.connected = false;
    outputs.cleanup();
    dropRequests();
    mspQueue.unlock();
    mspQueue.savesHeld = false;
    delete env.stored.savesHeld;
    env.logged = [];
    Object.assign(env, { alerts: [], closed: 0, rebooted: false });
    // motors in the other profile of a multirotor preset: tabs/vtolReorder.js finds no VTOL layout
    env.vtol = { availability: () => ({ available: false, reason: 'motorReorderReasonVtolProfile' }) };
    Object.assign(env.GUI, {
        PROFILES_CHANGED: { CONTROL: 1, BATTERY: 2, MIXER: 4 }, log: (key) => env.logged.push(key), switchery() {}, updateStatusBar() {}, updateProfileChange: (changed) => { if (changed) leaveTab(); }, handleReconnect() {},
        tab_switch_cleanup: () => { env.rebooted = true; },
    });
    Object.assign(env.FC, {
        CONFIG: { uid: [1, 2, 3], profile: 0, battery_profile: 0, mixer_profile: 0, armingFlags: 0 }, MIXER_CONFIG: {},
        MOTOR_RULES: new MotorMixerRuleCollection(), SERVO_RULES: { setServoCount() {} },
    });
});

describe('moving the motors', () => {
    const HINT = '#motor-reorder-hint';
    const ERROR = '#motor-reorder-error strong';

    async function started() {
        const fc = new SimulatedFc();
        connect(fc);
        await opens();
        fc.twitches = [];
        fire('#motor-reorder-start');
        await wait(50);
        assert.deepEqual(fc.twitches, [], 'nothing moves before the props are confirmed off');
        start();
        await wait(50);
        return fc;
    }

    test('one output twitches until its motor is clicked; a motor can be clicked only once', async () => {
        const fc = await started();
        await wait(2100);
        click(3);
        await wait(50);
        click(3);
        await wait(50);
        assert.deepEqual(fc.twitches, [0, 0, 0, 1]);
        assert.equal(page.texts[HINT], 'motorReorderClickSpinning 2');
        for (const position of [0, 1, 2]) {
            click(position);
            await wait(50);
        }
        await wait(3000);
        assert.deepEqual(fc.twitches.slice(4), [2, 3, 'stop'], 'all found: everything stands still');
        click(0);
        await wait(3000);
        assert.deepEqual(fc.twitches.slice(7), [1], 'a click on the finished picture: one sequence');
    });

    test('the rotation check names the direction of every motor, Save comes with the last one', async () => {
        const fc = await started();
        CLICKS.forEach(click);
        fire('#motor-reorder-rotation');
        const buttons = () => ['next', 'save'].filter(name => page.toggled[`#motor-reorder-${name}-box`] !== 'is-hidden').join();
        const hints = [page.texts[HINT]];
        for (let i = 1; i < 4; i++) {
            // back to the first motor and to this one again; the last one is not open yet
            [0, i - 1, 3].forEach(output => click(CLICKS[output]));
            assert.deepEqual([buttons(), page.texts[HINT]], ['next', hints.at(-1)], `motor ${i}`);
            fire('#motor-reorder-save');
            fire('#motor-reorder-next');
            hints.push(page.texts[HINT]);
            ['#motor-reorder-next', '#motor-reorder-save'].forEach(secondClick);
            assert.equal(page.texts[HINT], hints.at(-1), 'a double click on "Next motor" is one click');
        }
        assert.equal(buttons(), 'save', 'the last motor');
        // front left, rear right, front right, rear left
        assert.deepEqual(hints, ['Cw 1', 'Cw 2', 'Ccw 3', 'Ccw 4'].map(text => `motorReorderRotation${text}`));
        await wait(100);
        click(3);
        await wait(50);
        assert.deepEqual([fc.twitches.at(-1), fc.writes, buttons()], [0, 0, 'save'], 'back to the first motor');
        click(CLICKS[3]);
        await wait(50);
        assert.deepEqual([fc.twitches.at(-1), buttons()], [3, 'save'], 'and to the last one again');
    });

    for (const [name, leave, open] of [
        ['any key', () => press('x'), true],
        ['Escape', () => press('Escape'), false],
        ['leaving the tab', leaveTab, false],
    ]) {
        test(`${name} stops the motor`, async () => {
            const fc = await started();
            leave();
            // a key pressed on a button clicks it afterwards
            if (open) ['start-over', 'start'].forEach((button) => fire(`#motor-reorder-${button}`));
            await wait(3000);
            assert.deepEqual([fc.twitches, outputs.isOpen()], [[0, 'stop'], open]);
        });
    }

    test('an arrow key does not', async () => {
        const fc = await started();
        press('ArrowUp');
        await wait(1000);
        assert.deepEqual(fc.twitches, [0, 0]);
    });

    test('a start that reaches the FC after the stop is stopped again', async () => {
        const fc = await started();
        fc.delay = (name) => (name === START ? 500 : 1);
        click(3);
        await wait(50);
        press('Escape');
        await wait(3000);
        assert.deepEqual(fc.twitches, [0, 1, 'stop', 'stop']);
    });

    test('the FC refuses the start: the dialog says so and sends no more', async () => {
        const fc = await started();
        fc.fault = (name) => (name === START ? 'refused' : undefined);
        click(3);
        await wait(3000);
        assert.deepEqual([fc.twitches, page.texts[ERROR]], [[0, 1, 'stop'], 'motorReorderRefused']);
    });

    test('a caller that gives no directions saves without the rotation check', async () => {
        connect(new SimulatedFc());
        await opens();
        env.modal.close();
        let saved;
        const source = { positions: getMotorPositions('tri'), save: async (assignment) => { saved = assignment; }, onOpen() {}, onClose() {}, afterSave() {} };
        reorderDialog.open(source);
        start();
        [2, 0, 1].forEach(click);
        fire('#motor-reorder-save');
        await wait(50);
        assert.deepEqual([saved, outputs.isOpen()], [[2, 0, 1], false]);
    });

    for (const fault of ['refused', 'silent']) {
        test(`firmware without the motor wizard (${fault}): not offered, and the tab loads`, async () => {
            const fc = new SimulatedFc();
            fc.fault = (name) => (name === STOP ? fault : undefined);
            connect(fc);
            page.texts = {};
            assert.equal(await opens(), false);
            assert.equal(page.texts['#motor-reorder-reason'], 'motorReorderReasonFirmware');
        });
    }
});

describe('saving the motor order', () => {
    test('all goes well: the new order is saved, the other profile stays', async () => {
        const { fc, save } = await opened();
        assert.equal(await save(), 'saved');
        assert.deepEqual([fc.saves, fc.eeprom], [1, [NEW, EMPTY]]);
        assert.deepEqual([env.closed, env.GUI.connect_lock], [1, false]);
    });

    test('every preset the dialog offers can be saved, whatever the FC rounds', async () => {
        const presets = mixer.getList().filter(m => [PLATFORM.MULTIROTOR, PLATFORM.TRICOPTER].includes(m.platform) && m.motorMixer.length && getMotorPositions(m.image));
        assert.ok(presets.length > 5);
        for (const preset of presets) {
            env.rebooted = false;
            const rules = preset.motorMixer.map(motorRuleWireValues);
            const { fc, save } = await opened(rules.map((_, i) => (i + 1) % rules.length), [...rules, NONE, NONE], preset.id, preset.platform);
            assert.equal(await save(), 'saved', preset.name);
            assert.deepEqual(fc.eeprom[0].map(r => r.map(answered)), [...rules.slice(1), rules[0], NONE, NONE].map(r => r.map(answered)), preset.name);
            outputs.cleanup();
        }
    });

    test('a rule the FC refuses: the old rules are back', async () => {
        const { fc, save } = await opened();
        atWrite(fc, 2, () => 'refused');
        assert.equal(await save(), RESTORED);
        assertOldRules(fc);
        // and the dialog can be used again
        fire('#motor-reorder-start-over');
        locateAll(CLICKS);
        assert.equal(await save(), 'saved');
        assert.deepEqual(fc.eeprom, [NEW, EMPTY]);
    });

    test('a rule the queue gives up: the old rules are back', async () => {
        const { fc, save } = await opened();
        atWrite(fc, 1, () => { mspQueue.lock(); setTimeout(() => mspQueue.unlock(), 4000); });
        assert.equal(await save(), RESTORED);
        assertOldRules(fc);
    });

    test('a rule that is acknowledged but lost: the old rules are back', async () => {
        const { fc, save } = await opened();
        atWrite(fc, 2, () => 'ignored');
        assert.equal(await save(), RESTORED);
        assertOldRules(fc);
    });

    test('a rule that is never answered: the old rules are back', async () => {
        const { fc, save } = await opened();
        fc.fault = (name) => (name === WRITE && fc.writes >= 2 && fc.writes <= 4 ? 'silent' : undefined);
        assert.equal(await save(), RESTORED);
        assertOldRules(fc);
    });

    test('a late reply to an earlier try hides that a rule is lost: the old rules are back', async () => {
        const { fc, save } = await opened();
        // Rule 2 and its retry (write 3) are answered late; the second reply arrives while rule 3 (write 4) waits
        fc.delay = (name) => (name === WRITE ? { 2: 3500, 3: 2000 }[fc.writes] ?? 1 : 1);
        atWrite(fc, 4, () => 'silent');
        assert.equal(await save(), RESTORED);
        assertOldRules(fc);
    });

    test('the old rules do not go back either: USB and battery off', async () => {
        const { fc, save } = await opened();
        fc.fault = (name) => (name === WRITE && fc.writes >= 2 ? 'ignored' : undefined);
        assert.equal(await save(), null);
        assertPowerOff(fc);
    });

    test('the link is lost while writing: the dialog ends, USB and battery off', async () => {
        const { fc, save } = await opened();
        fc.fault = () => (fc.writes >= 2 ? 'silent' : undefined);
        assert.equal(await save(), null);
        assertPowerOff(fc);
    });

    test('the link is lost before the first rule: the dialog ends, nothing is written', async () => {
        const { fc, save } = await opened();
        fc.fault = () => 'silent';
        assert.equal(await save(), 'motorReorderSaveFailed');
        assert.equal(fc.writes, 0);
        assertOldRules(fc);
    });

    test('one reply to the save is lost: the repeat makes up for it', async () => {
        const { fc, save } = await opened();
        fc.fault = (name) => (name === 'MSP_EEPROM_WRITE' && fc.saves === 0 ? 'reply lost' : undefined);
        assert.equal(await save(), 'saved');
        assert.deepEqual([fc.saves, fc.eeprom, env.alerts], [2, [NEW, EMPTY], []]);
    });

    test('the FC resets while it saves and answers the repeat: the old order is not told as saved', async () => {
        const { fc, save } = await opened();
        fc.fault = (name) => {
            if (name !== 'MSP_EEPROM_WRITE' || fc.reset) return undefined;
            fc.reset = true;
            fc.ram = copy(fc.eeprom);
            return 'silent';
        };
        assert.equal(await save(), null);
        assert.deepEqual([fc.saves, fc.eeprom, env.alerts], [1, [OLD, EMPTY], ['motorReorderPowerOff']]);
        assert.ok(!env.logged.includes('configurationEepromSaved'));
    });

    test('no reply to the save, nor to its repeat: USB and battery off, and what it may have saved is complete', async () => {
        const { fc, save } = await opened();
        fc.fault = (name) => (name === 'MSP_EEPROM_WRITE' ? 'reply lost' : undefined);
        assert.equal(await save(), null);
        assert.deepEqual([fc.ram, fc.eeprom, env.alerts], [[NEW, EMPTY], [NEW, EMPTY], ['motorReorderPowerOff']]);
    });

    // What the app can send that makes the FC save, by hand from fc_msp.c; the calibrations save when they are done
    const SAVES = ['MSP_EEPROM_WRITE', 'MSP_WP_MISSION_SAVE', 'MSP_SELECT_SETTING', 'MSP2_INAV_SELECT_BATTERY_PROFILE', 'MSP2_INAV_SELECT_MIXER_PROFILE',
        'MSP_ACC_CALIBRATION', 'MSP_MAG_CALIBRATION', 'MSP2_INAV_OPFLOW_CALIBRATION'];
    const refused = () => SAVES.filter((name) => MSP.send_message(MSPCodes[name], [0], false, () => {}) === false);

    test('nothing else saves while the FC has a part of the new order, not even the repeat of an older save', async () => {
        const { fc, save } = await opened();
        // the reply to the older save is lost: the queue repeats it while the second rule gets no answer
        fc.fault = (name) => {
            if (name === 'MSP_EEPROM_WRITE') return 'reply lost';
            return name === WRITE && fc.writes >= 2 && fc.writes <= 4 ? 'silent' : undefined;
        };
        MSP.send_message(MSPCodes.MSP_EEPROM_WRITE, false, false, () => {});
        await wait(100);
        assert.equal(fc.saves, 1);
        fc.saves = 0;
        let tried;
        setTimeout(() => { tried = refused(); }, 1000);
        assert.equal(await save(), RESTORED);
        assert.deepEqual(tried, SAVES);
        assert.ok(env.logged.includes('mspSaveHeld'));
        assertOldRules(fc);
        assert.equal(mspQueue.savesHeld, false);
    });

    // The next connection, 20 s later, also of an app started anew: is a save refused then?
    const held = async (fc, uptime, uid = [1, 2, 3]) => {
        mock.timers.tick(20_000);
        dropRequests();
        mspQueue.savesHeld = false;
        connect(fc);
        env.FC.CONFIG.uid = uid;
        fc.uptime = uptime;
        let done = false;
        checkHeldSaves().then(() => { done = true; });
        await until(() => done);
        return mspQueue.savesHeld;
    };
    const LATER = Date.UTC(2027, 0, 1);
    for (const [name, change, uptime, uid] of [
        ['USB and battery off', () => {}, 5],
        ['another FC on the same port, on for longer', () => {}, 5000, [4, 5, 6]],
        ['the clock of the computer was set back', () => { env.stored.savesHeld = { '1,2,3': LATER }; }, 5],
    ]) {
        test(`rules nobody could take back: no save after a reconnect, but again after: ${name}`, async () => {
            const { fc, save } = await opened();
            // The profile is switched for two writes: the old rules are back, but the other profile has a part of the new ones
            fc.fault = (n) => { if (n === WRITE) fc.active = fc.writes === 2 || fc.writes === 3 ? 1 : 0; };
            assert.equal(await save(), null);
            assert.deepEqual(fc.ram, [OLD, [NONE, NEW[1], NEW[2], NONE, NONE]]);
            change();
            assert.equal(await held(fc, 300), true, 'on all the time');
            assert.deepEqual(refused(), SAVES);
            assert.equal(await opens(), false, 'a reorder would save them too');
            fc.fault = (n) => (n === 'MSP2_INAV_MISC2' ? 'refused' : undefined);
            assert.equal(await held(fc, 5), true, 'not known whether it has booted');
            fc.fault = () => {};
            fc.ram = copy(fc.eeprom);
            assert.equal(await held(uid ? new SimulatedFc() : fc, uptime, uid), false);
            assert.equal(await opens(), true);
        });
    }

    test('armed before the first rule: nothing is written', async () => {
        const { fc, save } = await opened();
        fc.armed = true;
        assert.equal(await save(), 'motorReorderReasonArmed');
        assert.equal(fc.writes, 0);
        assertOldRules(fc);
    });

    test('armed while writing: the old rules are back', async () => {
        const { fc, save } = await opened();
        atWrite(fc, 3, () => { fc.armed = true; });
        assert.equal(await save(), RESTORED);
        assertOldRules(fc);
    });

    test('armed right before the save: the FC refuses it, USB and battery off', async () => {
        const { fc, save } = await opened();
        fc.fault = (name) => { if (name === 'MSP_EEPROM_WRITE') fc.armed = true; };
        assert.equal(await save(), null);
        assertPowerOff(fc);
    });

    test('mixer profile switched before saving: nothing is written, even with the same rules in both', async () => {
        const { fc, save } = await opened();
        fc.ram[1] = copy(OLD);
        fc.active = 1;
        assert.equal(await save(), null, 'the tab reloads');
        assert.deepEqual([fc.writes, fc.saves], [0, 0]);
    });

    for (const [what, change] of [
        ['rules', (fc) => { fc.ram[0].splice(0, 2, FRONT_R, REAR_R); }],
        ['preset', (fc) => { fc.preset = 2; }],
    ]) {
        test(`${what} changed on the FC while the dialog was open: nothing is written`, async () => {
            const { fc, save } = await opened();
            change(fc);
            assert.equal(await save(), 'motorReorderFcChanged');
            assert.deepEqual([fc.writes, fc.saves], [0, 0]);
        });
    }

    for (const back of [null, 4]) {
        test(`mixer profile switched while writing${back ? ' and back' : ''}: nothing is saved, USB and battery off`, async () => {
            const { fc, save } = await opened();
            fc.fault = (name) => {
                if (name === WRITE && fc.writes === 2) fc.active = 1;
                if (name === WRITE && fc.writes === back) fc.active = 0;
            };
            assert.equal(await save(), null);
            assertPowerOff(fc);
            if (!back) assert.equal(fc.writes, 4, 'the old rules do not go into the other profile');
        });
    }

    test('mixer profile switched after the last rule: nothing is saved', async () => {
        const { fc, save } = await opened();
        fc.fault = (name) => { if (name === READ && fc.writes) fc.active = 1; };
        assert.equal(await save(), null);
        assertPowerOff(fc);
    });

    test('an unused slot between the rules: nothing is written', async () => {
        const { fc, save } = await opened(CLICKS, [REAR_R, NONE, FRONT_R, REAR_L, FRONT_L]);
        assert.equal(await save(), 'motorReorderFcChanged');
        assert.deepEqual([fc.writes, fc.saves], [0, 0]);
    });

    for (const [name, leave] of [
        ['closing the dialog', () => env.modal.close()],
        ['a click on another tab', leaveTab],
        ['Disconnect', disconnect],
    ]) {
        test(`${name} while writing waits until the FC has a complete order`, async () => {
            const { fc, save } = await opened();
            let open;
            atWrite(fc, 2, () => { setTimeout(() => { leave(); open = outputs.isOpen() && env.connected; }, 0); });
            assert.equal(await save(), 'saved');
            assert.equal(open, true, 'the dialog stays');
            assert.deepEqual(fc.eeprom, [NEW, EMPTY]);
        });
    }

    test('no key reaches the page behind the dialog while writing', async () => {
        const { fc, save } = await opened();
        let kept;
        atWrite(fc, 2, () => { kept = press('Tab'); });
        assert.equal(await save(), 'saved');
        assert.equal(kept, true);
    });

    test('the tab is left while the first request still waits for a status poll: nothing is written', async () => {
        const { fc } = await opened();
        dedup.put(MSPCodes.MSPV2_INAV_STATUS);
        fire('#motor-reorder-save');
        leaveTab();
        await wait(30_000);
        assert.equal(fc.writes, 0);
        assertOldRules(fc);
    });

    test('the tab is left before the first rule: nothing is written', async () => {
        const { fc, save } = await opened();
        fc.fault = (name) => { if (name === READ) setTimeout(leaveTab, 0); };
        fire('#motor-reorder-save');
        await wait(30_000);
        assert.equal(outputs.isOpen(), false);
        assert.equal(fc.writes, 0);
        assertOldRules(fc);
    });
});

describe('a VTOL (motors in both mixer profiles): picture and save from tabs/vtolReorder.js', () => {
    test('the tab waits with leaving until its save is through', async () => {
        const fc = new SimulatedFc();
        connect(fc);
        let through;
        env.vtol = {
            availability: () => ({ available: true, reason: null }),
            source: () => ({ positions: getMotorPositions('quad_x'), image: '', saveStepKey: 'motorReorderVtolStep4', explanationKey: 'motorReorderVtolTiltView',
                save: () => new Promise((resolve, reject) => { through = reject; }) }),
        };
        let loaded = false;
        outputs.probeFirmware(() => mspHelper.loadMotorMixRules(() => { loaded = true; }));
        await until(() => loaded);
        env.FC.MOTOR_RULES.getInactive = () => [{}];
        outputs.init({ isArmed: () => false, motorDirectionInverted: () => 0, onOpen() {}, onClose() {} });
        fire('#motor-reorder-open');
        assert.ok(outputs.isOpen(), 'the dialog opens');
        start();
        CLICKS.forEach(click);
        fire('#motor-reorder-save');
        assert.equal(outputs.isSaving(), true);
        const left = outputs.cleanup();
        through(Object.assign(new Error(RESTORED), { key: RESTORED }));
        await left;
        assert.equal(outputs.isSaving(), false);
    });

    test('its text speaks of the motor rules, not of two mixer profiles the FC may not use', () => {
        assert.doesNotMatch(JSON.parse(read('locale/en/messages.json'))[RESTORED].message, /profile/i);
    });

    test('the backup goes once the FC has the new or the old order, else it stays for the next connection', async () => {
        const save = async (error) => {
            const log = [];
            const tab = read('tabs/vtolReorder.js');
            const rules = [{ throttle: 1 }];
            const env = { FC: { MOTOR_RULES: { get: () => rules, getInactive: () => rules } }, REORDER_REASON, layoutId: () => 'tiltQuad', wired: () => [0], vtolMotorPositions: () => [{}], picture: () => '',
                isTiltLayout: () => true, plainMotorRule: (r) => r, keep: () => {}, forget: () => log.push('forgotten'), vtolTask: (fn) => fn('io'),
                reorderVtolMotors: async ({ assignment, expected }, io) => { log.push([assignment, expected, io]); if (error) throw Object.assign(new Error(), error); } };
            env.failure = cut(tab, 'function failure(', env);
            const key = await cut(tab, 'function vtolReorderSource(', env)().save([0]).then(() => 'saved', (e) => e.key);
            assert.deepEqual(log.shift(), [[0], [rules, rules], 'io']);
            return [key, log];
        };
        assert.deepEqual(await save(null), ['saved', ['forgotten']]);
        assert.deepEqual(await save({ restored: true }), [RESTORED, ['forgotten']]);
        assert.deepEqual(await save({ part: 'expected' }), ['motorReorderFcChanged', ['forgotten']]);
        assert.deepEqual(await save({ restoreFailed: new Error() }), ['motorReorderVtolRestoreFailed', []]);
    });

    describe('one that was cut off, on the next connection', () => {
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
});

test('Outputs tab: the next tab opens only once a save is through', async () => {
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
