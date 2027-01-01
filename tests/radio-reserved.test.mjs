#!/usr/bin/env node
/**
 * Modes & Radio Wizard: the RC channels something else on the flight controller uses (js/radioSetup/reserved.js). For
 * every template, the Custom model and both presets: no switch, knob or ARM on such a channel without an error, and the
 * model comes back from the radio on the same channels. Where the entries come from: tests/radio-wizard-tab.test.mjs.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    TEMPLATES, PROFILES, PRESETS, BOX, registerRowTemplates, unregisterRowTemplates, templateWithoutPresets, templateKnobs, tuningRanges, otherAdjustmentChannels,
    reservedUsers, blockedChannels,
} from '../js/radioSetup/index.js';
import { assignmentModel, presetModel } from '../js/radioWizardKnobs.js';
import { loadRadioModel } from '../js/radioWizardLoad.js';
import { logicConditionChannelUses } from '../js/gliderTriggers.js';

const { BEEPER, NAV_RTH } = BOX;
const FC = { servoChannels: [], conditionChannels: [], linkChannels: 16, rcMap: [0, 1, 3, 2] };
const other = (channel) => ({ channel, user: 'VTOL switch' });
const reads = (channel) => ({ channel, user: 'logic condition 4', soft: true });
const errors = (findings) => findings.filter((f) => f.level === 'error').map((f) => f.code);
const CHANNELS = Array.from({ length: 12 }, (_, i) => i + 5);

const custom = (transmitter, options = {}) => {
    const { view, edgetx } = assignmentModel({ ...FC, transmitter, ...options });
    return { findings: view.findings, ok: !view.hasErrors, file: edgetx.ok, ranges: view.ranges, yaml: edgetx.yaml, view,
        used: view.rows.concat(view.knobs).flatMap((row) => row.channel || []).concat(view.ranges.map((r) => r.channel)) };
};
const preset = (transmitter, name, options = {}) => {
    const { view, edgetx } = presetModel({ ...FC, transmitter, preset: name, ...options });
    return { findings: edgetx.findings, ok: !edgetx.hasErrors, file: edgetx.ok, ranges: edgetx.ranges, yaml: edgetx.yaml, view,
        used: edgetx.channels.map((c) => c.channel).concat(view.knobs.flatMap((k) => k.channel || [])) };
};

describe('no model takes a channel something else uses without an error', () => {
    test('every template, the Custom model and the presets, CH5 to CH16', (t) => {
        registerRowTemplates();
        t.after(unregisterRowTemplates);
        const templates = Object.keys(TEMPLATES).filter((id) => PROFILES[id]);
        assert.ok(templates.length > 40, `${templates.length}`);
        templates.forEach((id) => {
            const knob = templateKnobs(TEMPLATES[id]).at(-1);
            const knobs = knob ? { [knob.name]: { steps: [BEEPER, null] } } : {};
            const models = [(options) => custom(id, options), (options) => custom(id, { knobs, ...options })]
                .concat(templateWithoutPresets(id) ? [] : PRESETS.map((name) => (options) => preset(id, name, options)));
            models.forEach((model, k) => {
                const free = model({});
                CHANNELS.forEach((channel) => {
                const taken = model({ reservedChannels: [other(channel)] });
                assert.ok(!taken.used.includes(channel) || (!taken.ok && !taken.file), `${id} ${k} CH${channel}`);
                // a soft user never locks; in a preset (k > 1) it moves nothing, in a Custom model everything but the core
                const read = model({ reservedChannels: [reads(channel)] });
                assert.equal(read.ok, free.ok, `${id} ${k} CH${channel} read`);
                if (k > 1) assert.deepEqual([read.yaml, read.ranges], [free.yaml, free.ranges], `${id} ${k} CH${channel} read`);
                else assert.ok(!read.used.includes(channel) || channel <= 7, `${id} ${k} CH${channel} read`);
                // every channel shared or passed over is told, once
                const told = (m) => m.findings.filter((f) => ['CHANNEL_SHARED', 'CHANNEL_SKIPPED'].includes(f.code)).map((f) => [f.level, Number(f.i18n.params[0]), f.i18n.params.at(-1)]);
                if (free.ok) assert.deepEqual(told(read), read.used.includes(channel) ? [['warn', channel, 'logic condition 4']] : free.used.includes(channel) ? [['info', channel, 'logic condition 4']] : [], `${id} ${k} CH${channel} told`);
                if (taken.ok && free.used.includes(channel)) assert.deepEqual(told(taken), [['info', channel, 'VTOL switch']], `${id} ${k} CH${channel} told`);
                });
            });
        });
    });

    test('a switch on CH7 and a helper channel of something else: RTH goes to CH8, the helper channel stays free', () => {
        const overrides = { SB: { 0: BEEPER }, SC: { 0: BEEPER } };
        const channels = (model) => Object.fromEntries(model.view.rows.filter((row) => row.channel).map((row) => [row.sw, row.channel]));
        assert.deepEqual(channels(custom('horus', { overrides })), { SF: 5, SA: 6, SD: 7, SB: 8, SC: 9 });
        const vtol = custom('horus', { overrides, reservedChannels: [other(7), other(10)] });
        assert.deepEqual([channels(vtol), vtol.ok, vtol.file], [{ SF: 5, SA: 6, SD: 8, SB: 9, SC: 11 }, true, true]);
        assert.deepEqual(vtol.ranges.filter((r) => r.id === NAV_RTH).map((r) => r.channel), [8]);
    });

    test('the errors name the user, those that only read the channel when there is nobody else', () => {
        const list = [reads(5), other(5), { channel: 5, user: 'Camber' }, reads(6)];
        assert.deepEqual([reservedUsers(list, 5), reservedUsers(list, 6), reservedUsers(list, 7), blockedChannels(list)], ['VTOL switch, Camber', 'logic condition 4', '', [5]]);
        const text = (model, code) => model.findings.find((f) => f.code === code).text;
        assert.match(text(custom('horus', { reservedChannels: list }), 'CORE_CHANNEL_RESERVED'), /^CH5 \(SF\).*but VTOL switch, Camber already uses it$/);
        assert.match(text(preset('horus', 'flightNav', { reservedChannels: list }), 'CORE_CHANNEL_RESERVED'), /^CH5 \(ARM\).*but VTOL switch, Camber already uses it$/);
        // the pilot's own channel: the error is translated, a switch without a mode there names the user as well
        assert.deepEqual(custom('horus', { pins: { SD: 9 }, reservedChannels: [other(9)] }).findings.find((f) => f.code === 'CHANNEL_RESERVED').i18n,
            { key: 'auxiliaryRadioWizardKnob_CHANNEL_RESERVED', params: ['SD', '9', 'VTOL switch'] });
        assert.deepEqual([[other(9)], []].map((reservedChannels) => text(custom('horus', { pins: { SG: 9 }, reservedChannels }), 'CHANNEL_WITHOUT_MODE')),
            ['SG sends CH9 without a mode on it, for: VTOL switch', 'SG sends CH9 without a mode on it']);
        assert.match(text(custom('horus', { pins: { SD: 9 }, reservedChannels: [other(9)] }), 'CHANNEL_RESERVED'), /^SD: CH9 is already used by VTOL switch$/);
    });

    test('the pilot\'s own channel: on one a condition reads a warning, with a hard user as well the error alone', () => {
        const told = (pins, reservedChannels) => { const model = custom('horus', { pins, reservedChannels }); return [model.file, ...model.findings.filter((f) => /^CHANNEL_/.test(f.code)).map((f) => f.code)]; };
        assert.deepEqual([told({ SD: 9 }, [reads(9)]), told({ SF: 5 }, [reads(5)]), told({ SD: 9 }, [reads(9), other(9)]), told({ SG: 9 }, [reads(9)])],
            [[true, 'CHANNEL_SHARED'], [true, 'CHANNEL_SHARED'], [false, 'CHANNEL_RESERVED'], [true, 'CHANNEL_WITHOUT_MODE']]);
    });

    test('a pin on a button of the ARM pair does not count: the pair stays on CH5 and is told', () => {
        const model = custom('gx12', { pins: { SG: 9 }, reservedChannels: [reads(5)] });
        assert.deepEqual([model.view.rows.find((row) => row.sw === 'SG').channel, model.findings.filter((f) => f.code === 'CHANNEL_SHARED').map((f) => f.i18n.params[0])], [5, ['5']]);
    });

    test('ARM on a step of a knob: its channel is CH5 as well', () => {
        const model = custom('horus', { overrides: { SF: { 1: null } }, knobs: { S1: { steps: [null, BOX.ARM] } }, reservedChannels: [other(5)] });
        assert.deepEqual([errors(model.findings), model.file], [['CORE_CHANNEL_RESERVED'], false]);
    });
});

describe('where the channels come from', () => {
    test('adjustment ranges: both channels, not the wizard\'s own set and not a free range', () => {
        const free = { slotIndex: 0, auxChannelIndex: 0, range: { start: 900, end: 900 }, adjustmentFunction: 0, auxSwitchChannelIndex: 0 };
        const own = { slotIndex: 1, auxChannelIndex: 2, range: { start: 1500, end: 2100 }, adjustmentFunction: 14, auxSwitchChannelIndex: 3 };
        assert.deepEqual(otherAdjustmentChannels([free, own, ...tuningRanges(10, 11, 0)]), [{ index: 1, channel: 7 }, { index: 1, channel: 8 }]);
        // always on: whatever stands on the activation channel does not matter
        assert.deepEqual(otherAdjustmentChannels([{ ...own, range: { start: 900, end: 2100 } }]), [{ index: 0, channel: 8 }]);
    });
    test('logic conditions: read or taken over; an operand not used and a disabled condition do not count', () => {
        const lc = (operation, a, b, enabled = 1) => ({ enabled, activatorId: -1, operation, operandAType: a[0], operandAValue: a[1], operandBType: b[0], operandBValue: b[1], flags: 0 });
        // 2 GREATER_THAN, 12 NOT (one operand), 38 RC_CHANNEL_OVERRIDE; operand type 1 = RC channel
        const uses = logicConditionChannelUses([lc(2, [1, 9], [0, 1500]), lc(12, [4, 0], [1, 6]), lc(38, [0, 7], [1, 10]), lc(2, [1, 12], [0, 1500], 0)]);
        assert.deepEqual(uses, [{ index: 0, channel: 9, override: false }, { index: 2, channel: 10, override: false }, { index: 2, channel: 7, override: true }]);
    });
});

describe('its own model loaded from the radio comes back on the same channels', () => {
    const TYPES = { '2pos': '2POS', '3pos': '3POS', momentary: 'TOGGLE' };
    const radioText = `board: x10\nswitchConfig: \n${TEMPLATES.horus.inventory.filter((e) => TYPES[e.type]).map((e) => `   ${e.name}:\n      type: ${TYPES[e.type]}\n`).join('')}`;
    const load = (model, reservedChannels, servoChannels = []) => loadRadioModel({
        modelText: model.yaml, radioText, linkChannels: 16, servoChannels, reservedChannels,
        fc: { ranges: model.ranges.map((r) => ({ id: r.id, auxChannelIndex: r.channel - 5, range: { start: r.start, end: r.end } })), rcmap: 'AETR', rangeLogic: 'OR', conditions: [] },
        presets: PRESETS.map((name) => ({ preset: name, wizard: (transmitter) => {
            const { edgetx } = presetModel({ ...FC, transmitter, preset: name, reservedChannels: reservedChannels || [] });
            return { transmitter, yaml: edgetx.yaml, ranges: edgetx.fcRanges, hasErrors: edgetx.hasErrors };
        } })),
    });
    test('Custom: the same model again, no channel pinned', () => {
        [[], [other(6)], [other(7), other(10)], [other(8), reads(9)]].forEach((reservedChannels) => {
            const options = { overrides: { SB: { 0: BEEPER }, SG: { 1: BEEPER } }, knobs: { S1: { steps: [null, BEEPER] } }, reservedChannels };
            const model = custom('horus', options);
            const result = load(model, reservedChannels);
            assert.deepEqual([result.state, result.channels, result.skipped], ['done', {}, []]);
            assert.equal(custom('horus', { overrides: result.overrides, knobs: result.knobs, pins: result.channels, reservedChannels }).yaml, model.yaml);
        });
    });
    test('the pilot\'s own channel that a condition only reads stays his', () => {
        assert.deepEqual(load(custom('horus', { pins: { SD: 9 }, reservedChannels: [reads(9)] }), [reads(9)]).channels, { SD: 9 });
    });
    test('a model from before the channel was taken: its switch moves on', () => {
        const result = load(custom('horus'), [other(7)]);
        assert.deepEqual([result.channels, custom('horus', { overrides: result.overrides, pins: result.channels, reservedChannels: [other(7)] }).ranges.find((r) => r.id === NAV_RTH).channel], [{}, 8]);
    });
    test('a preset stays the preset; while the channels are not read nothing is loaded', () => {
        PRESETS.forEach((name) => assert.deepEqual((({ model, skipped }) => [model, skipped])(load(preset('horus', name, { reservedChannels: [other(8)] }), [other(8)])), [name, []]));
        [load(custom('horus'), null), load(custom('horus'), [], null)].forEach((r) => assert.deepEqual([r.state, r.code], ['blocked', 'FC_UNREAD']));
    });
});
