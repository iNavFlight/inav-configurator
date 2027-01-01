'use strict';

// The INAV adjustment ranges of the in-flight tuning of the preset "Maiden & Tuning": Adj P chooses the parameter, Adj V
// changes its value.
//
// INAV maintenance-10.x, src/main/fc:
//   - a slot takes the first range that becomes active and keeps it until that one ends (rc_adjustments.c:716-737): two
//     ranges of one slot must never be active at the same time
//   - adjustment channel > 1700 us = +step, < 1300 us = -step, repeated at 2 Hz while held (rc_adjustments.c:653-704);
//     nothing is saved by itself

import { LEVEL_EDGES } from './presets.js';
import { dependsOnChannel } from './reserved.js';
import { FIRST_AUX_CHANNEL, CHANNEL_RANGE_MIN, CHANNEL_RANGE_STEP_WIDTH } from './ranges.js';

// adjustmentFunction_e (rc_adjustments.h:27-90)
const ADJUSTMENT = Object.freeze({
    NONE: 0, PITCH_P: 10, PITCH_FF: 13, ROLL_P: 14, ROLL_FF: 17, FW_LEVEL_TRIM: 58,
});

// Adj P levels 1-5, level 0 = none
const TUNING_ADJUSTMENTS = Object.freeze([ADJUSTMENT.ROLL_FF, ADJUSTMENT.PITCH_FF, ADJUSTMENT.ROLL_P, ADJUSTMENT.PITCH_P, ADJUSTMENT.FW_LEVEL_TRIM]);
const TUNING_LEVELS = TUNING_ADJUSTMENTS.length + 1;
export const MAX_ADJUSTMENT_RANGES = 20;
const ADJUSTMENT_SLOTS = 4;

const error = (code, text, params = []) => ({ level: 'error', code, text, i18n: { key: `auxiliaryRadioWizardAdjust_${code}`, params: params.map(String) } });

// A range that does nothing on the FC
const isFreeRange = (r) => r.adjustmentFunction === ADJUSTMENT.NONE || r.range.start >= r.range.end;

function tuningWindow(k) {
    const edges = LEVEL_EDGES[TUNING_LEVELS];
    return { start: edges[k], end: edges[k + 1] };
}

export function tuningRanges(selectChannel, valueChannel, slotIndex) {
    return TUNING_ADJUSTMENTS.map((adjustmentFunction, i) => ({
        slotIndex, auxChannelIndex: selectChannel - FIRST_AUX_CHANNEL, range: tuningWindow(i + 1), adjustmentFunction,
        auxSwitchChannelIndex: valueChannel - FIRST_AUX_CHANNEL,
    }));
}

// A set the wizard wrote: exactly the five functions, each on its own window, all with the same slot and channels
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

export function otherAdjustmentChannels(current) {
    const own = ownSet(current) || [];
    return current.flatMap((r, index) => (own.includes(index) || isFreeRange(r) ? []
        : [...(dependsOnChannel(r.range) ? [r.auxChannelIndex] : []), r.auxSwitchChannelIndex].map((aux) => ({ index, channel: aux + FIRST_AUX_CHANNEL }))));
}

// current: FC.ADJUSTMENT_RANGES, null = not read; tuning: null = the model has none, then an earlier set of the wizard is
// cleared. Ranges of anything else are never written.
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

// MSP_SET_ADJUSTMENT_RANGE (fc_msp.c:2316-2334)
export function encodeAdjustmentRangeWrite(w) {
    const step = (us) => (us - CHANNEL_RANGE_MIN) / CHANNEL_RANGE_STEP_WIDTH;
    return [w.index, w.slotIndex, w.auxChannelIndex, step(w.range.start), step(w.range.end), w.adjustmentFunction, w.auxSwitchChannelIndex];
}

export function adjustmentsWritten(writes, readBack) {
    return Array.isArray(readBack) && writes.every((w) => {
        const r = readBack[w.index];
        return Boolean(r) && r.slotIndex === w.slotIndex && r.auxChannelIndex === w.auxChannelIndex && r.range.start === w.range.start
            && r.range.end === w.range.end && r.adjustmentFunction === w.adjustmentFunction && r.auxSwitchChannelIndex === w.auxSwitchChannelIndex;
    });
}
