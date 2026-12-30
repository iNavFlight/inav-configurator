'use strict';

// In-flight tuning of the preset "Maiden & Tuning" on the flight controller: the INAV adjustment ranges that belong to
// the radio's channels Adj P (which parameter, 6 levels) and Adj V (value: +step / -step / hold). Pure: no DOM, no MSP.
//
// INAV maintenance-10.x, src/main/fc/...:
//   - 20 adjustment ranges (MAX_ADJUSTMENT_RANGE_COUNT, rc_adjustments.h), 4 slots (MAX_SIMULTANEOUS_ADJUSTMENT_COUNT
//     :138-139). A range is not set up while its function is ADJUSTMENT_NONE (updateAdjustmentStates
//     rc_adjustments.c:720-723) and never active while startStep >= endStep (isRangeActive, rc_modes.c:239-251); the
//     Adjustments tab stores a disabled range as function 0, 900-900 (tabs/adjustments.js:195-224).
//   - Active while the activation channel is >= 900 + 25 * start and < 900 + 25 * end (rc_modes.c:239-251). The slot
//     takes the first range that becomes active and drops it when that one ends (rc_adjustments.c:716-737): two
//     ranges of one slot must never be active at the same time.
//   - Step mode: adjustment channel > 1700 us = +step, < 1300 us = -step, repeated at 2 Hz while held, in between
//     nothing (processRcAdjustments rc_adjustments.c:653-704). Works armed and disarmed; nothing is saved by itself.
//   - MSP_ADJUSTMENT_RANGES 52 (20 x [slot, auxChannelIndex, startStep, endStep, function, auxSwitchChannelIndex]),
//     MSP_SET_ADJUSTMENT_RANGE 53 [index, slot < 4, auxChannelIndex, startStep, endStep, function,
//     auxSwitchChannelIndex] (fc_msp.c:891-901, 2316-2334); the Configurator: js/msp/MSPHelper.js:927-945, 3033-3066.

import { LEVEL_EDGES } from './presets.js';
import { dependsOnChannel } from './reserved.js';
import { FIRST_AUX_CHANNEL, CHANNEL_RANGE_MIN, CHANNEL_RANGE_STEP_WIDTH } from './ranges.js';

// adjustmentFunction_e (rc_adjustments.h:27-90)
export const ADJUSTMENT = Object.freeze({
    NONE: 0, PITCH_P: 10, PITCH_FF: 13, ROLL_P: 14, ROLL_FF: 17, FW_LEVEL_TRIM: 58,
});

// The five parameters of Adj P levels 1-5 (level 0 = none), in this order: the main terms of fixed-wing tuning plus
// the level trim. Defined here and nowhere else.
export const TUNING_ADJUSTMENTS = Object.freeze([ADJUSTMENT.ROLL_FF, ADJUSTMENT.PITCH_FF, ADJUSTMENT.ROLL_P, ADJUSTMENT.PITCH_P, ADJUSTMENT.FW_LEVEL_TRIM]);
// Levels of Adj P: none + one per parameter = the 6 bins of ExpressLRS Hybrid (presets.js LEVEL_WEIGHTS)
export const TUNING_LEVELS = TUNING_ADJUSTMENTS.length + 1;
export const MAX_ADJUSTMENT_RANGES = 20;
export const ADJUSTMENT_SLOTS = 4;

const error = (code, text, params = []) => ({ level: 'error', code, text, i18n: { key: `auxiliaryRadioWizardAdjust_${code}`, params: params.map(String) } });

// A range that does nothing on the FC
export const isFreeRange = (r) => r.adjustmentFunction === ADJUSTMENT.NONE || r.range.start >= r.range.end;

// Window of Adj P level k (1..5) on its channel
export function tuningWindow(k) {
    const edges = LEVEL_EDGES[TUNING_LEVELS];
    return { start: edges[k], end: edges[k + 1] };
}

// The five ranges of the tuning for Adj P / Adj V on these RC channels (1-based) and this slot
export function tuningRanges(selectChannel, valueChannel, slotIndex) {
    return TUNING_ADJUSTMENTS.map((adjustmentFunction, i) => ({
        slotIndex, auxChannelIndex: selectChannel - FIRST_AUX_CHANNEL, range: tuningWindow(i + 1), adjustmentFunction,
        auxSwitchChannelIndex: valueChannel - FIRST_AUX_CHANNEL,
    }));
}

// Indices of a set the wizard wrote earlier: exactly the five functions, each on its own window, all with the same
// slot, activation channel and adjustment channel. null when there is none (several: the first, by index).
function ownSet(current) {
    const candidates = current.map((r, index) => ({ r, index })).filter(({ r }) => !isFreeRange(r));
    for (const { r: first } of candidates) {
        const same = candidates.filter(({ r }) => r.slotIndex === first.slotIndex && r.auxChannelIndex === first.auxChannelIndex
            && r.auxSwitchChannelIndex === first.auxSwitchChannelIndex);
        const found = TUNING_ADJUSTMENTS.map((fn, i) => same.find(({ r }) => r.adjustmentFunction === fn
            && r.range.start === tuningWindow(i + 1).start && r.range.end === tuningWindow(i + 1).end));
        if (found.every(Boolean) && same.length === TUNING_ADJUSTMENTS.length) return found.map((f) => f.index);
    }
    return null;
}

// The channels of every other range that is in use: [{ index, channel }], the one that activates it (unless it is always
// on) and the one that steps it
export function otherAdjustmentChannels(current) {
    const own = ownSet(current) || [];
    return current.flatMap((r, index) => (own.includes(index) || isFreeRange(r) ? []
        : [...(dependsOnChannel(r.range) ? [r.auxChannelIndex] : []), r.auxSwitchChannelIndex].map((aux) => ({ index, channel: aux + FIRST_AUX_CHANNEL }))));
}

// planAdjustments({ current, tuning })
//   current: FC.ADJUSTMENT_RANGES as read ([{ slotIndex, auxChannelIndex, range, adjustmentFunction,
//            auxSwitchChannelIndex }] by index), null = not read
//   tuning:  { selectChannel, valueChannel } (RC channels of Adj P and Adj V), null = the model has no tuning
// Returns { ok, writes: [{ index, ...range }], ranges: the five wanted (empty without tuning), cleared: indices of an
// earlier set of the wizard that a model without tuning sets free, findings }. Ranges of anything else are never
// written. Without tuning nothing is needed: an unread list then only means nothing is cleared; with tuning it is not ok,
// and the model says so (radioWizardKnobs.js SERVO_RULES_UNREAD).
export function planAdjustments({ current, tuning }) {
    const findings = [];
    const none = (ok) => ({ ok, writes: [], ranges: [], cleared: [], findings });
    if (!Array.isArray(current)) {
        return none(!tuning);
    }
    const own = ownSet(current) || [];
    if (!tuning) {
        const free = { slotIndex: 0, auxChannelIndex: 0, range: { start: CHANNEL_RANGE_MIN, end: CHANNEL_RANGE_MIN }, adjustmentFunction: ADJUSTMENT.NONE, auxSwitchChannelIndex: 0 };
        return { ok: true, writes: own.map((index) => ({ index, ...free, range: { ...free.range } })), ranges: [], cleared: own, findings };
    }
    const foreign = current.map((r, index) => ({ r, index })).filter(({ r, index }) => !own.includes(index) && !isFreeRange(r));
    const select = tuning.selectChannel - FIRST_AUX_CHANNEL;
    const value = tuning.valueChannel - FIRST_AUX_CHANNEL;
    // Another range on one of the two channels would act on the tuning's signals: activated by Adj P / Adj V, or
    // stepped by them (Adj P sits at -100 % = step down while no parameter is chosen)
    const ours = [select, value];
    foreign.filter(({ r }) => ours.includes(r.auxChannelIndex) || ours.includes(r.auxSwitchChannelIndex)).forEach(({ r, index }) => {
        const channel = (ours.includes(r.auxChannelIndex) ? r.auxChannelIndex : r.auxSwitchChannelIndex) + FIRST_AUX_CHANNEL;
        findings.push(error('CHANNEL_USED', `Adjustment range ${index + 1} of the flight controller already uses CH${channel}`, [index + 1, channel]));
    });
    // Slot: the one of the earlier set, else the lowest no other range uses
    const used = new Set(foreign.map(({ r }) => r.slotIndex));
    let slotIndex = own.length ? current[own[0]].slotIndex : null;
    if (slotIndex === null || used.has(slotIndex)) {
        slotIndex = Array.from({ length: ADJUSTMENT_SLOTS }, (_, s) => s).find((s) => !used.has(s));
    }
    if (slotIndex === undefined) {
        findings.push(error('NO_SLOT', `All ${ADJUSTMENT_SLOTS} adjustment slots of the flight controller are in use`, [ADJUSTMENT_SLOTS]));
    }
    const indices = own.length ? own.slice() : current.map((r, index) => index).filter((index) => isFreeRange(current[index])).slice(0, TUNING_ADJUSTMENTS.length);
    if (indices.length < TUNING_ADJUSTMENTS.length) {
        findings.push(error('NO_SPACE', `The tuning needs ${TUNING_ADJUSTMENTS.length} free adjustment ranges, the flight controller has ${indices.length}`, [TUNING_ADJUSTMENTS.length, indices.length]));
    }
    if (findings.length) return none(false);
    const ranges = tuningRanges(tuning.selectChannel, tuning.valueChannel, slotIndex);
    return { ok: true, writes: ranges.map((r, i) => ({ index: indices[i], ...r })), ranges, cleared: [], findings };
}

// Payload of MSP_SET_ADJUSTMENT_RANGE for one write (fc_msp.c:2316-2334)
export function encodeAdjustmentRangeWrite(w) {
    const step = (us) => (us - CHANNEL_RANGE_MIN) / CHANNEL_RANGE_STEP_WIDTH;
    return [w.index, w.slotIndex, w.auxChannelIndex, step(w.range.start), step(w.range.end), w.adjustmentFunction, w.auxSwitchChannelIndex];
}

// The FC holds what was written: every write at its index, as read back afterwards
export function adjustmentsWritten(writes, readBack) {
    return Array.isArray(readBack) && writes.every((w) => {
        const r = readBack[w.index];
        return Boolean(r) && r.slotIndex === w.slotIndex && r.auxChannelIndex === w.auxChannelIndex && r.range.start === w.range.start
            && r.range.end === w.range.end && r.adjustmentFunction === w.adjustmentFunction && r.auxSwitchChannelIndex === w.auxSwitchChannelIndex;
    });
}
