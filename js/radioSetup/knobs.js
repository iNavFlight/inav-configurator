'use strict';

// Knobs and sliders: what the pilot assigned to them -> RC channel, INAV mode ranges and EdgeTX mix lines.
//
// An assignment is one of
//   { channel: 9 }            proportional, on a channel the FC's servo rules read
//   { steps: [42, null, 43] } travel cut into 2..6 equal steps, one mode or none per step, on a channel of its own
//
// Steps are cut on the radio: logical switches "knob > threshold" select constant levels. The raw knob value would not do:
// the 7 positions of ELRS Hybrid do not fit 4 or 5 equal steps, so near a border the neighbour's mode would be on.

import { BOX, DRASTIC_MODES, modeById } from './modes.js';
import { TEMPLATES } from './templates.js';
import { FIRST_AUX_CHANNEL, RC_CHANNEL_COUNT } from './ranges.js';
import { cellModes } from './radioSetup.js';
import { armTuneFindings } from './validate.js';
import { ELRS_SWITCH_LAST_CHANNEL } from './elrs.js';
import { reservedEntries, hardEntries, reservedUsers } from './reserved.js';
import { LEVEL_WEIGHTS, LEVEL_EDGES, checkLevelMargins } from './presets.js';

// Name printed on the radio -> EdgeTX mix source. A model file takes the name of the physical input, not the label
// (yaml_datastructs_funcs.cpp:293-294, 351-352); the pairs are in util/hw_defs/legacy_names.py and pot_config.py.
export const KNOB_SOURCES = Object.freeze({
    x10: Object.freeze({ S1: 'P1', S2: 'P3', LS: 'SL1', RS: 'SL2' }),
    gx12: Object.freeze({ P1: 'P1', P2: 'P2', S1: 'SL1', S2: 'SL2' }),
    pocket: Object.freeze({ S1: 'P1' }),
    tx16smk3: Object.freeze({ S1: 'P1', S2: 'P2', LS: 'SL1', RS: 'SL2' }),
    tx15: Object.freeze({ S1: 'P1', S2: 'P2' }),
    t15: Object.freeze({ S1: 'P1', S2: 'P2' }),        // template t15, also the boards t15pro and t15h7
    boxer: Object.freeze({ S1: 'P1', S2: 'P2' }),      // P3 is the 6POS element
});

// Never on a knob or slider, whatever the choice or the store says. ARM is allowed: it goes through the arm lock on the
// ARM channel, not on the knob's own.
export const KNOB_FORBIDDEN_MODES = Object.freeze([BOX.NAV_RTH, BOX.MANUAL, BOX.FAILSAFE, ...DRASTIC_MODES]);

export const KNOB_STEP_COUNTS = Object.freeze([2, 3, 4, 5, 6]);

// CH1-4 are the sticks, CH5-7 the fixed core (ARM, stabilisation, RTH).
export const FIRST_KNOB_CHANNEL = FIRST_AUX_CHANNEL + 3;

// Positions ExpressLRS Hybrid tells apart (elrs.js): 3 bit on CH6-11, 16 on CH12.
const hybridPositions = (channel) => (channel === ELRS_SWITCH_LAST_CHANNEL ? 16 : 7);

export function isKnob(element) {
    return Boolean(element) && (element.type === 'pot' || element.type === 'slider');
}

// On a radio of the pilot's own only the source read from its radio.yml counts: its edgetxBoard is just the schema family
export function knobSource(template, element) {
    if (template.custom) return element.edgetxSource || undefined;
    return (KNOB_SOURCES[template.edgetxBoard] || {})[element.name];
}

export function templateKnobs(template) {
    return template.inventory.filter((e) => isKnob(e) && knobSource(template, e));
}

export function isKnobMode(id) {
    return Number.isInteger(id) && modeById(id) !== null && !KNOB_FORBIDDEN_MODES.includes(id);
}

export const isKnobChannel = (channel) => Number.isInteger(channel) && channel >= FIRST_KNOB_CHANNEL && channel <= RC_CHANNEL_COUNT;

// A forbidden or unknown mode leaves its step empty, anything else that does not fit is dropped
export function sanitizeKnobs(template, raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    templateKnobs(template).forEach(({ name }) => {
        const entry = Object.hasOwn(raw, name) ? raw[name] : null;
        if (!entry || typeof entry !== 'object') return;
        if (Array.isArray(entry.steps) && KNOB_STEP_COUNTS.includes(entry.steps.length)) {
            out[name] = { steps: Array.from(entry.steps, (id) => (isKnobMode(id) ? id : null)) };
        } else if (entry.steps === undefined && isKnobChannel(entry.channel)) {
            out[name] = { channel: entry.channel };
        }
    });
    return out;
}

export function normalizeKnobs(stored) {
    const state = stored && typeof stored === 'object' ? stored : {};
    return Object.fromEntries(Object.entries(TEMPLATES).map(([id, template]) => [id, sanitizeKnobs(template, state[id])]));
}

const hasArm = (entry) => Boolean(entry && entry.steps) && entry.steps.includes(BOX.ARM);

export function knobArms(template, knobs = {}) {
    const clean = sanitizeKnobs(template, knobs);
    return templateKnobs(template).flatMap((e) => ((clean[e.name] && clean[e.name].steps) || [])
        .flatMap((id, pos, steps) => (id === BOX.ARM ? [{ sw: e.name, pos, source: knobSource(template, e), thresholds: stepThresholds(steps.length) }] : [])));
}

// Only the ARM steps of an assignment decide about a preset
export function armKnobs(template, knobs = {}) {
    return Object.fromEntries(Object.entries(sanitizeKnobs(template, knobs)).filter(([, entry]) => hasArm(entry))
        .map(([sw, { steps }]) => [sw, { steps: steps.map((id) => (id === BOX.ARM ? id : null)) }]));
}

// ARM steps use the ARM channel. servoChannels null = not read: any channel may be a servo's.
function wantsChannel(entry, servoChannels) {
    if (!entry) return false;
    if (entry.steps) return entry.steps.some((id) => id !== null && id !== BOX.ARM);
    return servoChannels === null || servoChannels.includes(entry.channel);
}

// Keeps the switches of a preset off every channel that moves a servo or is read by a logic condition, so each has one
// source. The 6POS counts as a knob once it carries a mode: behind the switches of every stage it would be on CH13, which
// ExpressLRS Hybrid and Wide do not send.
export function knobLayout({ template, stage, knobs = {}, overrides = {}, servoChannels = null, conditionChannels = null }) {
    const clean = sanitizeKnobs(template, knobs);
    const detents = template.inventory.some((e) => e.edgetxSource && Object.values(overrides[e.name] || {}).some((value) => cellModes(value).length));
    if (!detents && !Object.values(clean).some((entry) => wantsChannel(entry, servoChannels))) return null;
    return { stage, avoid: [...new Set([...(servoChannels || []), ...(conditionChannels || [])])].sort((a, b) => a - b) };
}

// Equal steps: upper border of step 1..n-1 in % of the travel from -100 to +100.
export function stepThresholds(count) {
    return Array.from({ length: count - 1 }, (_, k) => Math.round(-100 + (200 * (k + 1)) / count));
}

const finding = (level, code, text, ...params) => ({ level, code, text, i18n: { key: `auxiliaryRadioWizardKnob_${code}`, params: params.map(String) } });

// servoChannels, conditionChannels: channels the FC's servo rules and logic conditions read, null = not read.
// takenChannels: those of the model's switches and of ARM. reservedChannels: reserved.js; a proportional knob may share one
// only with servo rules and soft users.
// An ARM step is empty on the knob's own channel. An error finding means: nothing may be applied or written.
export function planKnobs({ template, knobs = {}, servoChannels = null, conditionChannels = null, takenChannels = [], reservedChannels = [] }) {
    const clean = sanitizeKnobs(template, knobs);
    const findings = [];
    const ranges = [];
    const mixes = [];
    const elements = templateKnobs(template);
    const wanting = elements.filter((e) => wantsChannel(clean[e.name], servoChannels));
    const channelOf = {};
    const reserved = reservedEntries(reservedChannels);
    const others = hardEntries(reserved).filter((entry) => !entry.servo);

    (servoChannels || []).filter((ch) => !isKnobChannel(ch)).forEach((ch) => {
        findings.push(ch < FIRST_KNOB_CHANNEL
            ? finding('info', 'CORE_CHANNEL', `CH${ch} moves a servo but belongs to the fixed core (ARM, stabilisation, RTH), so no knob or slider can feed it`, ch)
            : finding('info', 'HIGH_CHANNEL', `CH${ch} moves a servo, but the radio model ends at CH${RC_CHANNEL_COUNT}, so no knob or slider can feed it`, ch, RC_CHANNEL_COUNT));
    });
    if (wanting.length && servoChannels === null) {
        findings.push(finding('error', 'SERVO_RULES_UNREAD', 'The servo mixer rules are not read, so the channels of the knobs and sliders cannot be checked'));
    } else if (wanting.length && conditionChannels === null) {
        findings.push(finding('error', 'CONDITIONS_UNREAD', 'The logic conditions are not read, so the channels of the knobs and sliders cannot be checked'));
    }
    elements.filter((e) => e.verified === false && (wanting.includes(e) || hasArm(clean[e.name]))).forEach((e) => {
        findings.push(finding('error', 'UNVERIFIED', `${e.name} is not verified`, e.name));
    });

    elements.filter((e) => hasArm(clean[e.name])).forEach((e) => findings.push(...armTuneFindings(e.name, clean[e.name].steps)));

    // Proportional first: their channels are given by the FC.
    const users = new Set(takenChannels);
    elements.filter((e) => clean[e.name] && clean[e.name].channel).forEach((e) => {
        const { channel } = clean[e.name];
        if (!wanting.includes(e)) {
            findings.push(finding('warn', 'NOT_READ', `${e.name}: no servo rule of this flight controller reads CH${channel}; ${e.name} stays out of the model`, e.name, channel));
            return;
        }
        if (users.has(channel)) {
            findings.push(finding('error', 'CHANNEL_TAKEN', `${e.name}: CH${channel} already has another source (switch, knob or slider)`, e.name, channel));
        }
        if (others.some((entry) => entry.channel === channel)) {
            const user = reservedUsers(others, channel);
            findings.push(finding('error', 'CHANNEL_RESERVED', `${e.name}: CH${channel} is already used by ${user}`, e.name, channel, user));
        }
        users.add(channel);
        channelOf[e.name] = channel;
        mixes.push({ name: e.name, channel, source: knobSource(template, e) });
        if (channel <= ELRS_SWITCH_LAST_CHANNEL) {
            findings.push(finding('info', 'ELRS_HYBRID', `${e.name} (CH${channel}): ExpressLRS Hybrid sends only ${hybridPositions(channel)} positions`, e.name, channel, hybridPositions(channel)));
        }
    });

    const busy = new Set([...users, ...(servoChannels || []), ...(conditionChannels || []), ...reserved.map((entry) => entry.channel)]);
    wanting.filter((e) => clean[e.name].steps).forEach((e) => {
        const steps = clean[e.name].steps.map((id) => (id === BOX.ARM ? null : id));
        let channel = FIRST_KNOB_CHANNEL;
        while (busy.has(channel)) channel++;
        if (channel > RC_CHANNEL_COUNT) {
            findings.push(finding('error', 'NO_FREE_CHANNEL', `${e.name}: no free channel, CH${FIRST_KNOB_CHANNEL}-CH${RC_CHANNEL_COUNT} are in use`, e.name, FIRST_KNOB_CHANNEL, RC_CHANNEL_COUNT));
            return;
        }
        busy.add(channel);
        channelOf[e.name] = channel;
        const weights = LEVEL_WEIGHTS[steps.length];
        const edges = LEVEL_EDGES[steps.length];
        checkLevelMargins(channel, weights, edges).forEach((p) => {
            findings.push({ level: 'error', code: 'MARGIN', text: `${e.name} (CH${channel}) step ${p.level + 1}: ${p.us} us in ELRS ${p.mode} is too close to or outside its range` });
        });
        const own = [];
        steps.forEach((id, p) => {
            if (id === null || steps[p - 1] === id) return;
            let q = p;
            while (steps[q + 1] === id) q++;
            own.push({
                id, auxChannelIndex: channel - FIRST_AUX_CHANNEL, range: { start: edges[p], end: edges[q + 1] },
                channel, sw: e.name, fromPos: p, toPos: q,
            });
        });
        ranges.push(...own);
        mixes.push({ name: e.name, channel, source: knobSource(template, e), weights, thresholds: stepThresholds(steps.length), ranges: own });
    });

    return {
        knobs: elements.map((e) => {
            const entry = clean[e.name] || null;
            return {
                name: e.name, type: e.type, entry, channel: channelOf[e.name] || null,
                edges: entry && entry.steps ? LEVEL_EDGES[entry.steps.length] : null,
            };
        }),
        ranges,
        mixes: mixes.sort((a, b) => a.channel - b.channel),
        findings,
    };
}
