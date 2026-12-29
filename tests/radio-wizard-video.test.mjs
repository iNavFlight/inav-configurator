#!/usr/bin/env node
/**
 * Modes tab wizard: writing the chosen video system to the FC as osd_video_system. Comparison FC
 * against wizard, what locks the write, the index sent, unsaved mode ranges, and the
 * write sequence (confirm, write, read back, EEPROM, read back) with its failure cases.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    isArmed, compareVideoSystem, encodeVideoSystem, videoSystemLocks, modeRangesChanged, createVideoSystemWriter,
} from '../js/radioWizardVideo.js';
import { videoSystemChoices } from '../js/osdVideoSystems.js';

// Firmware order, inav maintenance-10.x src/main/fc/settings.yaml:77 and videoSystem_e in
// src/main/drivers/osd.h:46: AUTO 0, PAL 1, NTSC 2, HDZERO 3, DJIWTF 4, AVATAR 5, BF43COMPAT 6,
// BFHDCOMPAT 7, DJI_NATIVE 8.
const VIDEO_TYPES = ['AUTO', 'PAL', 'NTSC', 'HDZERO', 'DJIWTF', 'AVATAR', 'BF43COMPAT', 'BFHDCOMPAT', 'DJI_NATIVE'];
const analog = videoSystemChoices(VIDEO_TYPES, false);
const displayPort = videoSystemChoices(VIDEO_TYPES, true);

// A context in which writing is allowed; each test changes one thing.
function ctx(over) {
    return Object.assign({
        connected: true, osdAvailable: true, osdFeature: true, armed: false,
        choices: displayPort, fcType: 0, wizardName: 'HDZERO', modesDirty: false, busy: false,
    }, over);
}

test('index sent is the firmware index of the choice, only for selectable known systems', () => {
    assert.equal(encodeVideoSystem(analog, 'AUTO'), 0);
    assert.equal(encodeVideoSystem(analog, 'PAL'), 1);
    assert.equal(encodeVideoSystem(analog, 'NTSC'), 2);
    assert.equal(encodeVideoSystem(analog, 'HDZERO'), null);
    assert.equal(encodeVideoSystem(displayPort, 'HDZERO'), 3);
    assert.equal(encodeVideoSystem(displayPort, 'AVATAR'), 5);
    assert.equal(encodeVideoSystem(displayPort, 'DJI_NATIVE'), 8);
    assert.equal(encodeVideoSystem(displayPort, 'PAL'), 1);
    assert.equal(encodeVideoSystem(displayPort, 'AUTO'), null);
    assert.equal(encodeVideoSystem(displayPort, 'NTSC'), null);
    assert.equal(encodeVideoSystem(displayPort, 'SECAM'), null);
    assert.equal(encodeVideoSystem(displayPort, null), null);
    // A system of a newer firmware is listed but never written.
    assert.equal(encodeVideoSystem(videoSystemChoices([...VIDEO_TYPES, 'FUTURE_HD'], true), 'FUTURE_HD'), null);
});

test('comparison: same index is in sync, otherwise both sides are named', () => {
    assert.deepEqual(compareVideoSystem(analog, 0, 'AUTO'),
        { fcType: 0, fcName: 'AUTO', fcKnown: true, wizardName: 'AUTO', wizardType: 0, inSync: true });
    assert.deepEqual(compareVideoSystem(displayPort, 0, 'HDZERO'),
        { fcType: 0, fcName: 'AUTO', fcKnown: true, wizardName: 'HDZERO', wizardType: 3, inSync: false });
    assert.deepEqual(compareVideoSystem(displayPort, null, 'HDZERO'),
        { fcType: null, fcName: null, fcKnown: false, wizardName: 'HDZERO', wizardType: 3, inSync: false });
});

test('failure 2: a value the configurator does not know is shown as such and only replaced after confirmation', async () => {
    // Index past the table.
    assert.deepEqual(compareVideoSystem(displayPort, 9, 'HDZERO'),
        { fcType: 9, fcName: null, fcKnown: false, wizardName: 'HDZERO', wizardType: 3, inSync: false });
    // Name of a newer firmware, in the FC's own table.
    const future = videoSystemChoices([...VIDEO_TYPES, 'FUTURE_HD'], true);
    assert.deepEqual(compareVideoSystem(future, 9, 'HDZERO'),
        { fcType: 9, fcName: 'FUTURE_HD', fcKnown: false, wizardName: 'HDZERO', wizardType: 3, inSync: false });
    // The FC's unknown value is not a lock: the user may replace it, but only through the dialog.
    assert.deepEqual(videoSystemLocks(ctx({ choices: future, fcType: 9 })), []);
    const fc = fakeFc({ value: 9 });
    const result = await createVideoSystemWriter(fc.deps).run({ type: 3, oldType: 9, confirm: () => Promise.resolve(false) });
    assert.deepEqual(result, { status: 'cancelled' });
    assert.deepEqual(fc.calls, []);
    assert.equal(fc.value, 9);
});

test('locks: none when everything is in order, each reason on its own', () => {
    assert.deepEqual(videoSystemLocks(ctx({})), []);
    assert.deepEqual(videoSystemLocks(ctx({ connected: false })), ['disconnected']);
    assert.deepEqual(videoSystemLocks(ctx({ armed: true })), ['armed']);
    assert.deepEqual(videoSystemLocks(ctx({ fcType: null })), ['fcUnread']);
    assert.deepEqual(videoSystemLocks(ctx({ modesDirty: true })), ['unsavedModes']);
    assert.deepEqual(videoSystemLocks(ctx({ busy: true })), ['busy']);
    assert.deepEqual(videoSystemLocks(ctx({ unreadable: true })), ['unreadable']);
    assert.deepEqual(videoSystemLocks(ctx({ choices: analog, wizardName: 'HDZERO' })), ['needsDisplayPort']);
    assert.deepEqual(videoSystemLocks(ctx({ choices: displayPort, wizardName: 'NTSC' })), ['analogWithDisplayPort']);
    assert.deepEqual(videoSystemLocks(ctx({ wizardName: 'SECAM' })), ['invalidChoice']);
    assert.deepEqual(videoSystemLocks(ctx({ wizardName: null })), ['invalidChoice']);
    assert.deepEqual(videoSystemLocks(ctx({ choices: videoSystemChoices([...VIDEO_TYPES, 'FUTURE_HD'], true), wizardName: 'FUTURE_HD' })),
        ['invalidChoice']);
    assert.deepEqual(videoSystemLocks(ctx({ connected: false, armed: true, modesDirty: true })),
        ['disconnected', 'armed', 'unsavedModes']);
});

test('failure 3: the FC holds HDZERO, but the Ports tab no longer has an MSP DisplayPort port', () => {
    assert.deepEqual(videoSystemLocks(ctx({ choices: analog, fcType: 3, wizardName: 'HDZERO' })), ['needsDisplayPort']);
    // AUTO may be written, if the pilot chooses it.
    assert.deepEqual(compareVideoSystem(analog, 3, 'AUTO').inSync, false);
    assert.deepEqual(videoSystemLocks(ctx({ choices: analog, fcType: 3, wizardName: 'AUTO' })), []);
});

test('failure 5: FC without OSD or with the OSD feature off', () => {
    assert.deepEqual(videoSystemLocks(ctx({ osdAvailable: false, choices: [], fcType: null, wizardName: null })), ['noOsd']);
    assert.deepEqual(videoSystemLocks(ctx({ osdAvailable: false, connected: false })), ['disconnected', 'noOsd']);
    assert.deepEqual(videoSystemLocks(ctx({ osdFeature: false })), ['osdFeatureOff']);
});

test('armed is bit 2 of the arming flags', () => {
    assert.equal(isArmed(0), false);
    assert.equal(isArmed(4), true);
    assert.equal(isArmed(11), false); // bits 0, 1, 3
    assert.equal(isArmed(12), true); // bits 2, 3
    assert.equal(isArmed(undefined), false);
});

test('unsaved mode ranges: order does not matter, empty slots and modes without a row are ignored', () => {
    const r = (id, ch, start, end) => ({ id: id, auxChannelIndex: ch, range: { start: start, end: end } });
    const fc = [r(0, 0, 1700, 2100), r(11, 1, 900, 1300), r(99, 2, 1300, 1700), r(0, 0, 900, 900)];
    const known = [0, 11];
    assert.equal(modeRangesChanged([r(11, 1, 900, 1300), r(0, 0, 1700, 2100)], fc, known), false);
    assert.equal(modeRangesChanged([r(11, 1, 900, 1325), r(0, 0, 1700, 2100)], fc, known), true);
    assert.equal(modeRangesChanged([r(0, 0, 1700, 2100)], fc, known), true);
    assert.equal(modeRangesChanged([r(11, 2, 900, 1300), r(0, 0, 1700, 2100)], fc, known), true);
    assert.equal(modeRangesChanged([r(11, 1, 900, 1300), r(0, 0, 1700, 2100), r(0, 1, 900, 1300)], fc, known), true);
    assert.equal(modeRangesChanged([], [], known), false);
});

// A flight controller as the writer sees it. value is RAM, stored is EEPROM.
function fakeFc(options) {
    const fc = {
        value: options.value, stored: options.value, calls: [], connected: true, armed: false,
    };
    fc.deps = {
        timeoutMs: 20,
        blocker: () => (!fc.connected ? 'disconnected' : (fc.armed ? 'armed' : null)),
        writeValue: (type) => {
            fc.calls.push('write:' + type);
            if (options.onWrite) {
                return options.onWrite(type, fc);
            }
            fc.value = type;
            return Promise.resolve(true);
        },
        readValue: () => {
            fc.calls.push('read');
            if (options.onRead) {
                return options.onRead(fc);
            }
            return Promise.resolve(fc.value);
        },
        saveToEeprom: () => {
            fc.calls.push('eeprom');
            if (options.onSave) {
                return options.onSave(fc);
            }
            fc.stored = fc.value;
            return Promise.resolve(true);
        },
    };
    return fc;
}

const yes = () => Promise.resolve(true);

test('write: confirm, write, read back, EEPROM, read back', async () => {
    const fc = fakeFc({ value: 0 });
    const result = await createVideoSystemWriter(fc.deps).run({ type: 3, oldType: 0, confirm: yes });
    assert.deepEqual(result, { status: 'saved', value: 3 });
    assert.deepEqual(fc.calls, ['write:3', 'read', 'eeprom', 'read']);
    assert.equal(fc.stored, 3);
});

test('failure 1a: connection gone before writing, nothing is sent', async () => {
    const fc = fakeFc({ value: 0 });
    const result = await createVideoSystemWriter(fc.deps).run({
        type: 3, oldType: 0, confirm: () => { fc.connected = false; return Promise.resolve(true); },
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.outcome, 'nothingSent');
    assert.equal(result.reason, 'disconnected');
    assert.deepEqual(fc.calls, []);
    assert.equal(fc.stored, 0);
});

test('failure 1b: connection lost right after the write, no EEPROM write, no half saved state', async () => {
    const fc = fakeFc({
        value: 0,
        onWrite: (type, f) => { f.value = type; f.connected = false; return Promise.resolve(true); },
    });
    const result = await createVideoSystemWriter(fc.deps).run({ type: 3, oldType: 0, confirm: yes });
    assert.equal(result.outcome, 'notStored');
    assert.equal(result.stage, 'verify');
    assert.equal(result.reason, 'disconnected');
    assert.equal(result.rolledBack, false);
    assert.deepEqual(fc.calls, ['write:3']);
    assert.equal(fc.stored, 0);
});

test('failure 1c: the write is never answered (callbacks dropped on disconnect), timeout instead of a hang', async () => {
    let first = true;
    const fc = fakeFc({
        value: 0,
        onWrite: (type, f) => {
            if (first) {
                first = false;
                return new Promise(() => {});
            }
            f.value = type;
            return Promise.resolve(true);
        },
    });
    const writer = createVideoSystemWriter(fc.deps);
    const result = await writer.run({ type: 3, oldType: 0, confirm: yes });
    assert.equal(result.outcome, 'notStored');
    assert.equal(result.stage, 'write');
    assert.equal(result.reason, 'timeout');
    // Still connected: the previous value is written back and checked.
    assert.equal(result.rolledBack, true);
    assert.deepEqual(fc.calls, ['write:3', 'write:0', 'read']);
    assert.equal(fc.stored, 0);
    assert.equal(writer.isBusy(), false);
});

test('a refused write (FC keeps its value) is caught by the read back, nothing is stored', async () => {
    const fc = fakeFc({ value: 0, onWrite: () => Promise.resolve(true) });
    const result = await createVideoSystemWriter(fc.deps).run({ type: 3, oldType: 0, confirm: yes });
    assert.equal(result.outcome, 'notStored');
    assert.equal(result.stage, 'verify');
    assert.equal(result.reason, 'mismatch');
    assert.equal(result.value, 0);
    assert.equal(result.rolledBack, true);
    assert.deepEqual(fc.calls, ['write:3', 'read', 'write:0', 'read']);
});

test('setSetting failing (false, undefined or a rejection) stops before the EEPROM write', async () => {
    for (const outcome of [Promise.resolve(false), Promise.resolve(undefined), Promise.reject(new Error('refused'))]) {
        let first = true;
        const fc = fakeFc({
            value: 0,
            onWrite: (type, f) => {
                if (first) {
                    first = false;
                    return outcome;
                }
                f.value = type;
                return Promise.resolve(true);
            },
        });
        const result = await createVideoSystemWriter(fc.deps).run({ type: 3, oldType: 0, confirm: yes });
        assert.equal(result.outcome, 'notStored');
        assert.equal(result.stage, 'write');
        assert.ok(['refused', 'error'].includes(result.reason));
        assert.ok(!fc.calls.includes('eeprom'));
    }
});

test('EEPROM write refused or the stored value differs: reported as unconfirmed, no rollback', async () => {
    const refused = fakeFc({ value: 0, onSave: () => Promise.resolve(false) });
    let result = await createVideoSystemWriter(refused.deps).run({ type: 3, oldType: 0, confirm: yes });
    assert.equal(result.outcome, 'storeUnconfirmed');
    assert.equal(result.stage, 'save');
    assert.deepEqual(refused.calls, ['write:3', 'read', 'eeprom']);

    let reads = 0;
    const differs = fakeFc({ value: 0, onRead: (f) => Promise.resolve(++reads === 1 ? f.value : 0) });
    result = await createVideoSystemWriter(differs.deps).run({ type: 3, oldType: 0, confirm: yes });
    assert.equal(result.outcome, 'storeUnconfirmed');
    assert.equal(result.stage, 'verifyStored');
    assert.equal(result.value, 0);
    assert.deepEqual(differs.calls, ['write:3', 'read', 'eeprom', 'read']);
});

test('armed after the confirmation: nothing is sent', async () => {
    const fc = fakeFc({ value: 0 });
    const result = await createVideoSystemWriter(fc.deps).run({
        type: 3, oldType: 0, confirm: () => { fc.armed = true; return Promise.resolve(true); },
    });
    assert.equal(result.outcome, 'nothingSent');
    assert.equal(result.reason, 'armed');
    assert.deepEqual(fc.calls, []);
});

test('no valid index: nothing is sent', async () => {
    const fc = fakeFc({ value: 0 });
    const result = await createVideoSystemWriter(fc.deps).run({ type: null, oldType: 0, confirm: yes });
    assert.equal(result.outcome, 'nothingSent');
    assert.equal(result.reason, 'invalid');
    assert.deepEqual(fc.calls, []);
});

test('failure 4: double click or repeat, at most one write', async () => {
    const fc = fakeFc({ value: 0 });
    const writer = createVideoSystemWriter(fc.deps);
    let answer;
    const confirm = () => new Promise((resolve) => { answer = resolve; });
    const first = writer.run({ type: 3, oldType: 0, confirm: confirm });
    const second = await writer.run({ type: 3, oldType: 0, confirm: yes });
    assert.deepEqual(second, { status: 'busy' });
    assert.equal(writer.isBusy(), true);
    answer(true);
    assert.deepEqual(await first, { status: 'saved', value: 3 });
    assert.deepEqual(fc.calls.filter((c) => c.startsWith('write')), ['write:3']);
    assert.equal(writer.isBusy(), false);
    // A later, separate run is allowed again.
    const again = await writer.run({ type: 3, oldType: 3, confirm: () => Promise.resolve(false) });
    assert.deepEqual(again, { status: 'cancelled' });
});

test('every lock and failure reason has an English text', () => {
    const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
    const locks = ['disconnected', 'noOsd', 'osdFeatureOff', 'armed', 'fcUnread', 'needsDisplayPort',
        'analogWithDisplayPort', 'invalidChoice', 'unsavedModes', 'busy'];
    const reasons = ['disconnected', 'armed', 'timeout', 'refused', 'mismatch', 'invalid', 'error'];
    locks.forEach((lock) => assert.ok(messages['auxiliaryRadioWizardVideoLock_' + lock], lock));
    reasons.forEach((reason) => assert.ok(messages['auxiliaryRadioWizardVideoReason_' + reason], reason));
});
