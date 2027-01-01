'use strict';

// What a radio model does with a set of mode ranges: the value INAV receives for every position of its switches and knobs,
// and the modes that are on there. A result counts only when it is the same in every switch mode the radio link can use
// and EDGE_US away from a range border; anything else has a reason.

import { TEMPLATES, FIRST_AUX_CHANNEL, RC_CHANNEL_COUNT, isRangeActive, isSwitch } from './radioSetup/index.js';
import { edgetxToCrsf, crsfToInavMicros, elrsReceivedCrsf, ELRS_SWITCH_LAST_CHANNEL } from './radioSetup/elrs.js';
import { linkOf, frskyReceivedMicros } from './radioWizardLink.js';
import { EDGETX_SWITCH_TYPES } from './radioSetup/radioSd.js';
import { parseEdgetxYaml, UnreadableYaml, text } from './radioSetup/edgetxRead.js';
import { createEvaluator, moduleLink, Unevaluable, KNOB_MIN, KNOB_STATES } from './radioSetup/edgetxEval.js';
import { OPERATION } from './transpiler/transpiler/inav_constants.js';

const EDGE_US = 5;
// rx_min_usec / rx_max_usec defaults: INAV keeps the old value outside (inav settings.yaml:801-810, rx.c:491-492)
const PULSE_MIN = 885;
const PULSE_MAX = 2115;
const MAX_COMBINATIONS = 65536;      // per channel
export const MAX_EVALUATIONS = 400000;      // per question

// A knob passes a range border for a moment, whatever is set. It counts as standing there when its channel keeps one
// value for more than a hundredth of the travel.
export const PASSAGE_HOLD = Math.ceil(KNOB_STATES / 100);

// RC channels the FC's logic conditions replace before the modes see them (inav rx.c:685-692). Operand A is the channel;
// null = any, because the channel itself is computed (operand type not 0).
export function overriddenChannels(conditions) {
    const list = conditions.filter((c) => c.enabled && c.operation === OPERATION.RC_CHANNEL_OVERRIDE);
    return list.some((c) => c.operandAType !== 0) ? null : list.map((c) => c.operandAValue);
}

export const tryTo = (fn) => {
    try {
        return fn();
    } catch (e) {
        if (!(e instanceof Unevaluable)) throw e;
        return { reason: e.reason, detail: e.detail };
    }
};

export const usable = (ranges) => (ranges || []).filter((r) => r.range.start < r.range.end);
export const channelOf = (r) => r.auxChannelIndex + FIRST_AUX_CHANNEL;
const idsOn = (ranges, channel) => [...new Set(ranges.filter((r) => channelOf(r) === channel).map((r) => r.id))];
export const sizeOf = (control) => (control.type === 'knob' ? KNOB_STATES : control.positions.length);
const stateOf = (control, i) => (control.type === 'knob' ? i + KNOB_MIN : i);

// The radio.yml a radio of this template would have
function templateRadio(template) {
    const switches = template.inventory.filter((e) => isSwitch(e) && EDGETX_SWITCH_TYPES[e.type])
        .map((e) => [e.name, new Map([['type', EDGETX_SWITCH_TYPES[e.type]]])]);
    // A pot or slider may name its source as well, but it has no positions.
    const detents = template.inventory.filter((e) => e.edgetxSource && e.type === '6pos');
    return new Map([
        ['board', template.edgetxBoard], ['switchConfig', new Map(switches)],
        ['potsConfig', new Map(detents.map((e) => [e.edgetxSource, new Map([['type', 'multipos_switch']])]))],
        ['calib', new Map(detents.map((e) => [e.edgetxSource, new Map([['mid', String(e.positions.length - 1)]])]))],
    ]);
}

// Microseconds INAV can receive for the output of CH5 and up, one per way the link may code it
function receivedMicros(output, channel, link) {
    if (link.system === 'frsky') return frskyReceivedMicros(output);
    const crsf = edgetxToCrsf(output);
    const modes = link.switchModes && channel <= ELRS_SWITCH_LAST_CHANNEL
        ? ['hybrid', 'wide', 'fullRes'] : ['fullRes'];
    return [crsf, ...modes.map((mode) => elrsReceivedCrsf(crsf, channel, mode))].map(crsfToInavMicros);
}

// One model with one set of ranges: what is on, per channel and output value. linkChannels: id of the radio link
function system({ evaluator, start = 0, ranges, linkChannels, blocked = () => null }) {
    const link = linkOf(linkChannels);
    const channels = new Map();
    return {
        ranges,
        channel(number) {
            if (!channels.has(number)) {
                const own = ranges.filter((r) => channelOf(r) === number);
                const memo = new Map();
                const base = blocked(number) || tryTo(() => evaluator.channel(start + number));
                channels.set(number, base.reason ? base : {
                    ...base,
                    // sets: what may be on, more than one near a range border. us null: the output is not evaluable.
                    in(state) {
                        const output = tryTo(() => base.output(state));
                        return output.reason ? { output: null, us: null, ids: [], sets: [], ...output } : this.at(output);
                    },
                    at(output) {
                        if (!memo.has(output)) {
                            const us = receivedMicros(output, number, link);
                            const active = (v) => own.filter((r) => isRangeActive(r.range, v)).map((r) => r.id);
                            const key = (v) => [...new Set(active(v))].sort((a, b) => a - b).join();
                            const result = {
                                output, us: [Math.min(...us), Math.max(...us)], ids: [...new Set(active(us[0]))].sort((a, b) => a - b),
                                sets: [...new Set(us.flatMap((v) => [v - EDGE_US, v, v + EDGE_US].map(key)))],
                            };
                            if (own.length && (result.us[0] < PULSE_MIN || result.us[1] > PULSE_MAX)) result.reason = 'PULSE';
                            else if (result.sets.length > 1) result.reason = 'EDGE';
                            memo.set(output, result);
                        }
                        return memo.get(output);
                    },
                });
            }
            return channels.get(number);
        },
    };
}

// Visits every combination of the controls until visit() returns false. Returns false when there are too many.
export function eachCombination(controls, budget, visit) {
    const sizes = controls.map(sizeOf);
    const total = sizes.reduce((n, s) => n * s, 1);
    if (total > MAX_COMBINATIONS || total > budget.left) return false;
    const state = {};
    for (let i = 0; i < total; i++) {
        budget.left--;
        let rest = i;
        controls.forEach((control, d) => {
            state[control.id] = stateOf(control, rest % sizes[d]);
            rest = Math.floor(rest / sizes[d]);
        });
        if (visit(i, state) === false) break;
    }
    return true;
}

export const blockedBy = (code, detail = '', reason = null) => ({ state: 'blocked', code, detail, reason });

export function readCard(modelText, radioText) {
    let model;
    let radio;
    try {
        radio = parseEdgetxYaml(radioText);
    } catch (e) {
        if (!(e instanceof UnreadableYaml)) throw e;
        return blockedBy('RADIO_UNREADABLE', e.message);
    }
    try {
        model = parseEdgetxYaml(modelText);
    } catch (e) {
        if (!(e instanceof UnreadableYaml)) throw e;
        return blockedBy('MODEL_UNREADABLE', e.message);
    }
    return { model, radio, board: String(text(radio, 'board', '') || '').toLowerCase() };
}

export function cardSystem({ card: { model, radio, board }, fc, ranges, linkChannels }) {
    const ready = tryTo(() => {
        const found = moduleLink(model);
        return { link: found, evaluator: createEvaluator({ model, radio, board, start: found.start }) };
    });
    if (ready.reason) return blockedBy('MODEL_NOT_EVALUABLE', ready.detail, ready.reason);
    const { evaluator, link } = ready;
    const taken = overriddenChannels(fc.conditions);
    const replaced = (ch) => (taken === null || taken.includes(ch) ? { reason: 'FC_OVERRIDE', detail: `CH${ch}` } : null);
    // With AND a mode needs all of its ranges at once (updateActivatedModes, inav rc_modes.c:254-300)
    const several = (id, list) => fc.rangeLogic !== 'OR' && list.filter((r) => r.id === id).length > 1;
    const carried = linkOf(linkChannels).channels;
    const actual = system({
        evaluator, start: link.start, ranges, linkChannels,
        blocked: (ch) => {
            if (ch > carried || ch > RC_CHANNEL_COUNT) return { reason: 'LINK', detail: carried };
            if (ch === FIRST_AUX_CHANNEL && link.armSwitch) return { reason: 'ARM_SWITCH', detail: '' };
            if (replaced(ch)) return replaced(ch);
            return idsOn(ranges, ch).some((id) => several(id, ranges)) ? { reason: 'RANGE_LOGIC', detail: '' } : null;
        },
    });
    return { actual, evaluator, link, replaced };
}

export function wizardSystem(wizard, linkChannels) {
    const template = TEMPLATES[wizard.transmitter];
    return system({
        evaluator: createEvaluator({ model: parseEdgetxYaml(wizard.yaml), radio: templateRadio(template), board: template.edgetxBoard }),
        ranges: usable(wizard.ranges), linkChannels,
    });
}
