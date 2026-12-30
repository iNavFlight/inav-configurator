#!/usr/bin/env node
/**
 * In-flight tuning on the flight controller: the adjustment ranges of Adj P / Adj V (js/radioSetup/adjustments.js) and
 * how they are written (js/radioWizardApply.js). Expected values by hand from INAV maintenance-10.x:
 *   adjustmentFunction_e: ROLL_FF 17, PITCH_FF 13, ROLL_P 14, PITCH_P 10, FW_LEVEL_TRIM 58 (rc_adjustments.h)
 *   20 ranges, 4 slots; active while 900 + 25 * start <= us < 900 + 25 * end (rc_modes.c:239-251);
 *   step mode: > 1700 us +step, < 1300 us -step, in between nothing (rc_adjustments.c:678-688)
 *   MSP_SET_ADJUSTMENT_RANGE [index, slot, aux, startStep, endStep, function, auxSwitch] (fc_msp.c:2316-2334)
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { planAdjustments, encodeAdjustmentRangeWrite, adjustmentsWritten, generatePresetModel, TEMPLATES } from '../js/radioSetup/index.js';
import { runFcApply, writeAdjustmentRanges } from '../js/radioWizardApply.js';

// As MSPHelper reads a range; the Adjustments tab stores a free one as function 0, 900-900
const range = (slotIndex, aux, start, end, fn, sw) => ({ slotIndex, auxChannelIndex: aux, range: { start, end }, adjustmentFunction: fn, auxSwitchChannelIndex: sw });
const FREE = () => range(0, 0, 900, 900, 0, 0);
const fc = (changes = {}) => Array.from({ length: 20 }, (_, i) => changes[i] || FREE());
const TUNING = { selectChannel: 10, valueChannel: 11 };

// The five ranges by hand for Adj P CH10 (aux 5), Adj V CH11 (aux 6): windows of the 6 levels, level 0 none
const WANTED = (slot, aux = 5, sw = 6) => [
    range(slot, aux, 1150, 1350, 17, sw), range(slot, aux, 1350, 1500, 13, sw), range(slot, aux, 1500, 1650, 14, sw),
    range(slot, aux, 1650, 1875, 10, sw), range(slot, aux, 1875, 2100, 58, sw),
];
const at = (indices, list) => list.map((r, i) => ({ index: indices[i], ...r }));
const codes = (plan) => plan.findings.map((f) => [f.code, f.level, f.i18n.params]);

describe('which ranges are written', () => {
    test('an empty flight controller: the first five, slot 1', () => {
        const plan = planAdjustments({ current: fc(), tuning: TUNING });
        assert.deepEqual([plan.ok, plan.writes, plan.cleared, plan.findings], [true, at([0, 1, 2, 3, 4], WANTED(0)), [], []]);
    });
    test('foreign ranges stay where they are: the next free ones, the next free slot', () => {
        const foreign = { 0: range(0, 2, 1300, 1700, 22, 2), 2: range(0, 3, 900, 2100, 32, 3) };
        const plan = planAdjustments({ current: fc(foreign), tuning: TUNING });
        assert.deepEqual([plan.ok, plan.writes], [true, at([1, 3, 4, 5, 6], WANTED(1))]);
        assert.equal(plan.writes.some((w) => w.index === 0 || w.index === 2), false);
        // a range with a function but no width does nothing on the FC (isRangeActive): free
        assert.deepEqual(planAdjustments({ current: fc({ 0: range(1, 2, 1500, 1500, 22, 2) }), tuning: TUNING }).writes, at([0, 1, 2, 3, 4], WANTED(0)));
    });
    test('the wizard\'s own set is written again at its places and slot, also on other channels', () => {
        const own = Object.fromEntries(WANTED(2).map((r, i) => [10 + i, r]));
        const plan = planAdjustments({ current: fc({ ...own, 0: range(0, 2, 1300, 1700, 22, 2) }), tuning: { selectChannel: 11, valueChannel: 12 } });
        assert.deepEqual(plan.writes, at([10, 11, 12, 13, 14], WANTED(2, 6, 7)));
        // the same set again: the same writes, nothing new taken
        assert.deepEqual(planAdjustments({ current: fc(own), tuning: TUNING }).writes, at([10, 11, 12, 13, 14], WANTED(2)));
    });
    test('a model without tuning sets the wizard\'s own set free, nothing else', () => {
        const own = Object.fromEntries(WANTED(1).map((r, i) => [3 + i, r]));
        const plan = planAdjustments({ current: fc({ ...own, 0: range(0, 2, 1300, 1700, 22, 2) }), tuning: null });
        assert.deepEqual([plan.ok, plan.cleared, plan.writes], [true, [3, 4, 5, 6, 7], [3, 4, 5, 6, 7].map((index) => ({ index, ...FREE() }))]);
        // four of five, or one window changed by the pilot: not the wizard's, left alone
        const four = Object.fromEntries(WANTED(1).slice(0, 4).map((r, i) => [3 + i, r]));
        assert.deepEqual(planAdjustments({ current: fc(four), tuning: null }).writes, []);
        const changed = { ...own, 4: range(1, 5, 1350, 1525, 13, 6) };
        assert.deepEqual(planAdjustments({ current: fc(changed), tuning: null }).writes, []);
        // not read: nothing to do without tuning
        assert.deepEqual([planAdjustments({ current: null, tuning: null }).ok, planAdjustments({ current: null, tuning: null }).writes], [true, []]);
    });
});

describe('when nothing may be written', () => {
    test('not read (the model says so, radio-wizard-tab.test.mjs)', () => {
        const plan = planAdjustments({ current: null, tuning: TUNING });
        assert.deepEqual([plan.ok, plan.writes, codes(plan)], [false, [], []]);
    });
    test('no space: 16 ranges in use, 4 free', () => {
        const busy = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i, range(i % 4 === 3 ? 2 : 0, 0, 900, 1300, 22, 1)]));
        const plan = planAdjustments({ current: fc(busy), tuning: TUNING });
        assert.deepEqual([plan.ok, plan.writes, codes(plan)], [false, [], [['NO_SPACE', 'error', ['5', '4']]]]);
    });
    test('no slot: all four used by other ranges', () => {
        const busy = Object.fromEntries([0, 1, 2, 3].map((slot) => [slot, range(slot, 0, 900, 1300, 22, 1)]));
        const plan = planAdjustments({ current: fc(busy), tuning: TUNING });
        assert.deepEqual([plan.ok, codes(plan)], [false, [['NO_SLOT', 'error', ['4']]]]);
    });
    test('another range already listens to CH10 or CH11', () => {
        const plan = planAdjustments({ current: fc({ 7: range(1, 6, 900, 1300, 22, 1) }), tuning: TUNING });
        assert.deepEqual([plan.ok, codes(plan)], [false, [['CHANNEL_USED', 'error', ['8', '11']]]]);
        // as the adjustment channel of another range as well: Adj P at -100 % would step it down all the time
        assert.deepEqual(codes(planAdjustments({ current: fc({ 7: range(1, 2, 900, 1300, 22, 5) }), tuning: TUNING })), [['CHANNEL_USED', 'error', ['8', '10']]]);
        assert.equal(planAdjustments({ current: fc({ 7: range(1, 2, 900, 1300, 22, 4) }), tuning: TUNING }).ok, true);
    });
});

describe('the windows against what the radio sends', () => {
    // Adj P levels in us, Hybrid / Wide / Full Res (presets.js LEVEL_WEIGHTS: -100, -44, -15, 15, 44, 100 %)
    const ADJP_US = [[1000, 1000, 988], [1275, 1270, 1275], [1425, 1428, 1423], [1575, 1571, 1576], [1725, 1730, 1725], [2000, 2000, 2011]];
    const active = (r, us) => us >= r.range.start && us < r.range.end;
    test('each level hits its own range and no other, in all three ExpressLRS modes; level 0 none', () => {
        const ranges = planAdjustments({ current: fc(), tuning: TUNING }).ranges;
        ADJP_US.forEach((modes, level) => modes.forEach((us) => {
            const hit = ranges.map((r, i) => (active(r, us) ? i + 1 : null)).filter(Boolean);
            assert.deepEqual(hit, level ? [level] : [], `level ${level} at ${us} us`);
        }));
    });
    test('Adj V: -100 % steps down, 0 holds, 100 % steps up', () => {
        const step = (us) => (us > 1700 ? 1 : us < 1300 ? -1 : 0);
        assert.deepEqual([[1000, 1000, 988], [1500, 1508, 1500], [2000, 2000, 2011]].map((list) => list.map(step)), [[-1, -1, -1], [0, 0, 0], [1, 1, 1]]);
    });
    test('the generator\'s channels and the plan agree', () => {
        const model = generatePresetModel({ template: TEMPLATES.horus, preset: 'maidenTuning', reservedChannels: [8] });
        const plan = planAdjustments({ current: fc(), tuning: model.tuning });
        // servo on CH8: Adj P CH10 (aux 5), Adj V CH11 (aux 6), the preset's channels from CH7 on (RTH on the mode channel)
        assert.deepEqual(plan.writes, at([0, 1, 2, 3, 4], WANTED(0, 5, 6)));
        const adjp = model.channels.find((c) => c.role === 'ADJP');
        assert.deepEqual(adjp.levels.slice(1).map((l) => [l.range.start, l.range.end]), WANTED(0).map((r) => [r.range.start, r.range.end]));
    });
});

describe('MSP and read back', () => {
    test('payload of MSP_SET_ADJUSTMENT_RANGE', () => {
        assert.deepEqual(encodeAdjustmentRangeWrite({ index: 3, ...range(1, 5, 1150, 1350, 17, 6) }), [3, 1, 5, 10, 18, 17, 6]);
        assert.deepEqual(encodeAdjustmentRangeWrite({ index: 19, ...range(3, 9, 1875, 2100, 58, 10) }), [19, 3, 9, 39, 48, 58, 10]);
        assert.deepEqual(encodeAdjustmentRangeWrite({ index: 7, ...FREE() }), [7, 0, 0, 0, 0, 0, 0]);
    });
    test('read back: every field at its index', () => {
        const writes = at([2, 3], WANTED(1).slice(0, 2));
        assert.equal(adjustmentsWritten(writes, fc({ 2: WANTED(1)[0], 3: WANTED(1)[1] })), true);
        assert.equal(adjustmentsWritten(writes, fc({ 2: WANTED(1)[0], 3: { ...WANTED(1)[1], auxSwitchChannelIndex: 5 } })), false);
        assert.equal(adjustmentsWritten(writes, fc({ 2: WANTED(1)[0] })), false);
        assert.equal(adjustmentsWritten(writes, null), false);
    });
});

describe('writing: read again, plan again, write, read back, store', () => {
    // An FC in memory: send() writes into it, save() stores
    function fakeFc({ list = fc(), saveOk = true, keep = true, sendFails = false, readFails = false } = {}) {
        const log = [];
        const state = { list: list.map((r) => ({ ...r, range: { ...r.range } })) };
        return {
            log, state,
            read: async () => { log.push('read'); if (readFails) throw new Error('x'); return state.list.map((r) => ({ ...r, range: { ...r.range } })); },
            send: async (w) => {
                log.push(`send ${w.index}`);
                if (sendFails) throw new Error('x');
                if (keep) { const { index, ...r } = w; state.list[index] = r; }
            },
            save: async () => { log.push('eeprom'); return saveOk; },
        };
    }
    const replan = (current) => planAdjustments({ current, tuning: TUNING });
    const planned = at([0, 1, 2, 3, 4], WANTED(0));
    test('saved: five writes, read back, EEPROM', async () => {
        const f = fakeFc();
        assert.deepEqual(await writeAdjustmentRanges({ ...f, replan, planned }), { status: 'saved', reason: null });
        assert.deepEqual(f.log, ['read', 'send 0', 'send 1', 'send 2', 'send 3', 'send 4', 'read', 'eeprom']);
    });
    test('the FC changed since the confirmation: nothing sent', async () => {
        const f = fakeFc({ list: fc({ 0: range(0, 2, 1300, 1700, 22, 2) }) });
        assert.deepEqual(await writeAdjustmentRanges({ ...f, replan, planned }), { status: 'nothingSent', reason: 'changed' });
        assert.deepEqual(f.log, ['read']);
        const unread = fakeFc({ readFails: true });
        assert.deepEqual(await writeAdjustmentRanges({ ...unread, replan, planned }), { status: 'nothingSent', reason: 'error' });
    });
    test('not taken, not stored, lost on the way', async () => {
        assert.deepEqual(await writeAdjustmentRanges({ ...fakeFc({ keep: false }), replan, planned }), { status: 'notStored', reason: 'readBack' });
        const refused = fakeFc({ saveOk: false });
        assert.deepEqual(await writeAdjustmentRanges({ ...refused, replan, planned }), { status: 'notStored', reason: 'eeprom' });
        assert.deepEqual(await writeAdjustmentRanges({ ...fakeFc({ sendFails: true }), replan, planned }), { status: 'unconfirmed', reason: 'error' });
    });
    test('in the apply: after the modes, before the video system; a failure stops the video system', async () => {
        const apply = async (adjust) => {
            const steps = [];
            const result = await runFcApply({
                blocker: () => null, confirm: async () => true, unchanged: () => true, setModes: () => () => {}, connected: () => true,
                saveModes: async () => { steps.push('modes'); return { status: 'saved' }; },
                writeAdjustments: async () => { steps.push('adjust'); return adjust; },
                writeVideo: async () => { steps.push('video'); return { status: 'saved' }; },
                pollMs: 1, timeoutMs: 1000,
            });
            return { result, steps };
        };
        assert.deepEqual(await apply({ status: 'saved', reason: null }), {
            result: { status: 'saved', adjust: { status: 'saved', reason: null }, video: { status: 'saved' } }, steps: ['modes', 'adjust', 'video'],
        });
        assert.deepEqual(await apply({ status: 'notStored', reason: 'eeprom' }), {
            result: { status: 'saved', adjust: { status: 'notStored', reason: 'eeprom' }, video: null }, steps: ['modes', 'adjust'],
        });
    });
});
