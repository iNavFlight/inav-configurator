'use strict';

// Knobs and sliders (template types 'pot' and 'slider') of the Modes & Radio Wizard: what the pilot
// assigned to them -> RC channel, INAV mode ranges and EdgeTX mix lines. Pure, no DOM/FC/MSP.
//
// An assignment is one of
//   { channel: 9 }            proportional: feeds a channel the FC's servo rules read. The FC keeps
//                             everything as it is, the radio gets one mix line knob -> channel.
//   { steps: [42, null, 43] } travel cut into 2..6 equal steps from -100 % to +100 %, one mode (box
//                             permanent id) or none per step, on a channel of its own.
//
// Steps are cut ON THE RADIO: logical switches "knob > threshold" select constant levels with the
// weights and range edges of the preset channels (presets.js LEVEL_WEIGHTS / LEVEL_EDGES). The raw
// knob value would not do: the 7 positions of ELRS Hybrid do not fit 4 or 5 equal steps, so near a
// border the neighbour's mode would be on. With levels every point of a step arrives in the middle
// of its range in every ELRS mode, and the border is at the same place of the travel in all of them.
//
// EdgeTX v2.12.5, names of the mix sources (radio/...): r_mixSrcRaw looks a name up among the FLEX
// inputs (src/storage/yaml/yaml_datastructs_funcs.cpp:293-294), w_mixSrcRaw writes the same name
// (:351-352): the physical input name, not the label on the screen (src/analogs.cpp:81-100). The
// names are P<n> for ADC ..POT<n> and SL<n> for ..SLIDER<n> (util/hw_defs/hal_adc.py:63-74). What
// the radio prints and shows is the label in util/hw_defs/legacy_names.py:
//   x10    P1 = S1 :27-33, P2 = 6POS :34-40, P3 = S2 :41-47, SL1 = LS :48-54, SL2 = RS :55-61, for the
//          targets x10, x10express, t16, tx16s, t18, f16, v16 (:5); inputs in
//          src/targets/horus/hal.h:492-501
//   gx12   P1 :683-689, P2 :690-696, SL1 = S1 :697-703, SL2 = S2 :704-710; inputs in
//          src/targets/taranis/hal.h:1746-1749
//   pocket P1 = S1 :1200-1206; input in src/targets/taranis/hal.h:1807, no POT2 :1808-1810
// EdgeTX v2.12.6, radio/util/hw_defs/pot_config.py and legacy_names.py:
//   tx16smk3 P1 = S1, P2 = S2, SL1 = LS, SL2 = RS (pot_config :207-214, legacy :93-150)
//   tx15, t15, t15pro, t15h7 P1 = S1, P2 = S2 (pot_config :147-150, 174-185, legacy :160-, 238-)
//   boxer    P1 = S1, P2 = S2, P3 = 6P (labels; older file names POT1, POT2, 6POS; pot_config :4-8, legacy :654-).
//            The wizard calls P3 "6POS" as the drawing does (drawings/boxer.js) and as the Horus element.
// "S1" itself is only a legacy name on x10 and no source name at all on gx12 and pocket.
// Values: calibratedAnalogs, -1024..+1024 (src/mixer.cpp:378-385). Logical switch "a > x":
// x > calc100toRESX(percent) for a source below the global variables (src/switches.cpp:526, 559-577),
// read from "<source>,<percent>" (yaml_datastructs_funcs.cpp:2270-2277).

import { BOX, DRASTIC_MODES, modeById } from './modes.js';
import { TEMPLATES } from './templates.js';
import { FIRST_AUX_CHANNEL, RC_CHANNEL_COUNT } from './ranges.js';
import { cellModes } from './radioSetup.js';
import { armTuneFindings } from './validate.js';
import { ELRS_SWITCH_LAST_CHANNEL } from './elrs.js';
import { reservedEntries, hardEntries, reservedUsers } from './reserved.js';
import { LEVEL_WEIGHTS, LEVEL_EDGES, checkLevelMargins } from './presets.js';

// Template element -> EdgeTX mix source, per board (see above).
export const KNOB_SOURCES = Object.freeze({
    x10: Object.freeze({ S1: 'P1', S2: 'P3', LS: 'SL1', RS: 'SL2' }),
    gx12: Object.freeze({ P1: 'P1', P2: 'P2', S1: 'SL1', S2: 'SL2' }),
    pocket: Object.freeze({ S1: 'P1' }),
    tx16smk3: Object.freeze({ S1: 'P1', S2: 'P2', LS: 'SL1', RS: 'SL2' }),
    tx15: Object.freeze({ S1: 'P1', S2: 'P2' }),
    t15: Object.freeze({ S1: 'P1', S2: 'P2' }),        // template t15, also the boards t15pro and t15h7
    boxer: Object.freeze({ S1: 'P1', S2: 'P2' }),      // P3 is the 6POS element
});

// Never on a knob or slider, whatever the choice or the store says. ARM is the pilot's to put there: it goes through the
// arm lock on the ARM channel (edgetxBasics.js "ARM on a step"), not on the knob's own.
export const KNOB_FORBIDDEN_MODES = Object.freeze([BOX.NAV_RTH, BOX.MANUAL, BOX.FAILSAFE, ...DRASTIC_MODES]);

export const KNOB_STEP_COUNTS = Object.freeze([2, 3, 4, 5, 6]);

// CH1-4 are the sticks, CH5-7 the fixed core (ARM, stabilisation, RTH).
export const FIRST_KNOB_CHANNEL = FIRST_AUX_CHANNEL + 3;

// Positions ExpressLRS Hybrid tells apart (elrs.js): 3 bit on CH6-11, 16 on CH12.
const hybridPositions = (channel) => (channel === ELRS_SWITCH_LAST_CHANNEL ? 16 : 7);

export function isKnob(element) {
    return Boolean(element) && (element.type === 'pot' || element.type === 'slider');
}

// EdgeTX mix source of a knob or slider: on a radio of the pilot's own only the element's own edgetxSource (read
// from its radio.yml potsConfig, customRadios.js; its edgetxBoard is just the schema family), else KNOB_SOURCES of
// the board; undefined = none known.
export function knobSource(template, element) {
    if (template.custom) return element.edgetxSource || undefined;
    return (KNOB_SOURCES[template.edgetxBoard] || {})[element.name];
}

// Assignable knobs and sliders of a template, in inventory order.
export function templateKnobs(template) {
    return template.inventory.filter((e) => isKnob(e) && knobSource(template, e));
}

export function isKnobMode(id) {
    return Number.isInteger(id) && modeById(id) !== null && !KNOB_FORBIDDEN_MODES.includes(id);
}

export const isKnobChannel = (channel) => Number.isInteger(channel) && channel >= FIRST_KNOB_CHANNEL && channel <= RC_CHANNEL_COUNT;

// Stored assignments of one transmitter, reduced to its knobs with allowed values: a forbidden or
// unknown mode leaves its step empty, anything else that does not fit is dropped.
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

// Assignments of every transmitter with a template.
export function normalizeKnobs(stored) {
    const state = stored && typeof stored === 'object' ? stored : {};
    return Object.fromEntries(Object.entries(TEMPLATES).map(([id, template]) => [id, sanitizeKnobs(template, state[id])]));
}

const hasArm = (entry) => Boolean(entry && entry.steps) && entry.steps.includes(BOX.ARM);

// ARM steps of the assigned knobs and sliders, for armPlace() and layout.knobArm: { sw, pos, source, thresholds } each
export function knobArms(template, knobs = {}) {
    const clean = sanitizeKnobs(template, knobs);
    return templateKnobs(template).flatMap((e) => ((clean[e.name] && clean[e.name].steps) || [])
        .flatMap((id, pos, steps) => (id === BOX.ARM ? [{ sw: e.name, pos, source: knobSource(template, e), thresholds: stepThresholds(steps.length) }] : [])));
}

// The assignment with nothing but its ARM steps: the part of it that decides about a preset; {} without one
export function armKnobs(template, knobs = {}) {
    return Object.fromEntries(Object.entries(sanitizeKnobs(template, knobs)).filter(([, entry]) => hasArm(entry))
        .map(([sw, { steps }]) => [sw, { steps: steps.map((id) => (id === BOX.ARM ? id : null)) }]));
}

// A knob that wants a channel: steps with a mode other than ARM (ARM has the ARM channel), or a channel the servo rules
// read (while they are not read: any channel).
function wantsChannel(entry, servoChannels) {
    if (!entry) return false;
    if (entry.steps) return entry.steps.some((id) => id !== null && id !== BOX.ARM);
    return servoChannels === null || servoChannels.includes(entry.channel);
}

// Channel layout of a preset with knobs (radioWizardKnobs.js presetModel; the Custom model always has
// one, assignmentModel()): null without an assigned knob, else { stage, avoid } with
// every channel that moves a servo or is read by a logic
// condition, so that each of them has one source. The knob with detents (6POS, a switch of the
// template) counts as well once it carries a mode in the overrides: behind the switches of every stage
// it would be on CH13, which ExpressLRS Hybrid and Wide do not send.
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

// Everything that follows from the assignments.
//   servoChannels:     RC channels the FC's servo rules read; null = not read
//   conditionChannels: RC channels the FC's logic conditions read (Camber and Butterfly among them);
//                      null = not read
//   takenChannels:     RC channels of the model's switches and of ARM
//   reservedChannels:  the RC channels something else uses (reserved.js); a proportional knob may share one only with
//                      servo rules and soft users
// An ARM step is empty on the knob's own channel: ARM and its range come from buildModeRanges() / generatePresetModel().
// Returns
//   knobs    one entry per knob: { name, type, entry (or null), channel (null = not mixed), edges }
//   ranges   mode ranges in the shape of buildModeRanges().ranges
//   mixes    input of the model generators: { name, channel, source, weights?, thresholds?, ranges? }
//   findings { level, code, text, i18n }; an error means: nothing may be applied or written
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

    // Steps: lowest free channel from CH8 on that no switch, other knob or anything else on the FC uses.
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
        // ranges: those of this knob, for the basic functions of the generators (edgetxBasics.js)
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
