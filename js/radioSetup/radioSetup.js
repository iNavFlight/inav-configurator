'use strict';

// Modes & Radio Wizard core: (template, profile, stage, user overrides) -> switch assignment,
// RC channel map and INAV mode ranges. Pure, no DOM/FC/MSP dependencies.
//
// Output ranges use the configurator's own representation (FC.MODE_RANGES entries as decoded
// in js/msp/MSPHelper.js MSP_MODE_RANGES and encoded in sendModeRanges):
//   { id: <box permanent id>, auxChannelIndex: <0 = CH5>, range: { start: us, end: us } }
// with start/end on the 25 us grid within 900..2100.

import { ACRO, BOX } from './modes.js';
import { isSwitch } from './templates.js';
import { positionEdges, FIRST_AUX_CHANNEL } from './ranges.js';

// Mode ids of a cell value (number | ACRO | number[] | null). ACRO yields none.
export function cellModes(value) {
    if (value === null || value === undefined || value === ACRO) {
        return [];
    }
    return (Array.isArray(value) ? value : [value]).filter((v) => v !== null && v !== ACRO);
}

// The two push buttons of a profile whose ARM is a button pair (profiles.js core.ARM.pair), null for ARM on a switch.
// The PROPOSAL only: where ARM really sits is armPlace() of the cells (the pilot may move it).
export function armPair(profile) {
    const pair = profile && profile.core && profile.core.ARM && profile.core.ARM.pair;
    return Array.isArray(pair) && pair.length === 2 ? pair : null;
}

// channelMap()'s name for the ARM channel while ARM sits on an element with steps (armPlace() stepped): that channel carries
// the arm lock's output and belongs to no switch.
export const ARM_CHANNEL_KEY = 'ARM';

const armCells = (template, cells) => template.inventory.flatMap((element) => (cells[element.name] || [])
    .flatMap((cell, pos) => (cell && cellModes(cell.value).includes(BOX.ARM) ? [{ sw: element.name, pos, element }] : [])));

// Text of the error ARM_COUNT, for ARM on no place or on several that are no pair (or on one button of a preset's pair)
export function armCountText(template, cells, knobArm = []) {
    const at = [...armCells(template, cells), ...knobArm].map(({ sw }) => sw);
    const names = [...new Set(at)];
    if (!at.length) return 'ARM is assigned to no position; it must be exactly one';
    if (at.length === 1) return `ARM is left on the push button ${at[0]} alone; it must be on both buttons of a pair or on exactly one other position`;
    if (names.length === 1) return `ARM is assigned to ${at.length} positions of ${names[0]}; it must be exactly one`;
    return `ARM is assigned to ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}; it must be exactly one position`;
}

// Where ARM sits in the cells (resolveAssignment().cells): { sw, pos, pair } or null when it sits on no position or on
// more than one that do not make a pair. A pair = ARM on the pressed position of exactly two different push buttons and
// nowhere else (edgetxBasics.js "ARM on a pair of push buttons"); sw / pos name the first of them in inventory order.
// An element with steps (a multi-position switch, or a knob or slider: knobArm = its ARM steps, knobs.js knobArms(), passed
// through) gives stepped: true. ExpressLRS sends the ARM channel as one bit, so such an element does not feed it: the
// radio's arm lock does (edgetxBasics.js "ARM on a step"), and the element's other modes go on a channel of its own.
// Whether the place is allowed (latching switch, one position) is validate.js's business, not this one's.
export function armPlace(template, cells, knobArm = []) {
    const at = armCells(template, cells);
    if (at.length + knobArm.length === 1 && knobArm.length) return { ...knobArm[0], pair: null, stepped: true };
    if (knobArm.length) return null;
    if (at.length === 1) return { sw: at[0].sw, pos: at[0].pos, pair: null, ...(at[0].element.type === '6pos' ? { stepped: true } : {}) };
    if (at.length === 2 && at[0].sw !== at[1].sw && at.every((a) => a.element.type === 'momentary' && a.pos === 1)) {
        return { sw: at[0].sw, pos: 1, pair: [at[0].sw, at[1].sw] };
    }
    return null;
}

// The switches of the three core roles as the cells have them (the proposal of the profile moved by the pilot):
//   arm:  armPlace()'s switch, else the proposal's;  pair: armPlace()'s pair, null on a switch; stepped: armPlace()'s
//         place, only there on an element with steps (arm is then no switch that feeds the ARM channel)
//   stab: the proposal's stabilisation switch while it carries anything (a mode or ACRO), else the first switch with a
//         stabilisation mode (ANGLE, HORIZON, MANUAL), else null
//   rth:  the first switch with NAV RTH, else null
export function coreSwitches(template, profile, cells, knobArm = []) {
    const place = armPlace(template, cells, knobArm);
    const { ARM, STAB } = profile.core;
    const occupied = (sw) => (cells[sw] || []).some((c) => c && (c.value === ACRO || cellModes(c.value).length > 0));
    const has = (sw, ids) => (cells[sw] || []).some((c) => c && cellModes(c.value).some((id) => ids.includes(id)));
    const switches = template.inventory.filter(isSwitch).map((e) => e.name);
    const stab = STAB && occupied(STAB.sw) ? STAB.sw : (switches.find((sw) => has(sw, [BOX.ANGLE, BOX.HORIZON, BOX.MANUAL])) || null);
    return {
        arm: place ? place.sw : ARM.sw,
        pair: place ? place.pair : null,
        stab,
        rth: switches.find((sw) => has(sw, [BOX.NAV_RTH])) || null,
        ...(place && place.stepped ? { stepped: place } : {}),
    };
}

function switchMap(template) {
    const map = new Map();
    template.inventory.forEach((e) => { map.set(e.name, e); });
    return map;
}

// Builds the cell grid. overrides: { [switch]: { [positionIndex]: value } }, applied last and
// to every cell (core included); value null clears a cell. Returns problems for references to
// unknown switches/positions and for stage cells that collide with the core (ignored).
export function resolveAssignment(template, profile, stage, overrides = {}) {
    const elements = switchMap(template);
    const cells = {};
    const problems = [];
    template.inventory.filter(isSwitch).forEach((e) => { cells[e.name] = e.positions.map(() => null); });

    const target = (sw, pos, origin) => {
        if (!cells[sw]) {
            const e = elements.get(sw);
            problems.push({ code: 'UNKNOWN_SWITCH', sw, origin, text: e ? `${sw} (${e.type}) is no switch` : `${sw} does not exist on ${template.id}` });
            return false;
        }
        if (!Number.isInteger(pos) || pos < 0 || pos >= cells[sw].length) {
            problems.push({ code: 'BAD_POSITION', sw, pos, origin, text: `${sw} has no position ${pos}` });
            return false;
        }
        return true;
    };

    const { ARM, RTH, STAB } = profile.core;
    // ARM on a button pair: the pressed position of each button
    (armPair(profile) || [ARM.sw]).forEach((sw) => {
        if (target(sw, ARM.pos, 'core')) cells[sw][ARM.pos] = { value: BOX.ARM, src: 'core' };
    });
    // RTH null / a stabilisation mode null: the proposal leaves it out (profiles.js platformProfile(), a box the FC lacks)
    if (RTH && target(RTH.sw, RTH.pos, 'core')) cells[RTH.sw][RTH.pos] = { value: BOX.NAV_RTH, src: 'core' };
    STAB.modes.forEach((value, pos) => {
        if (value !== null && target(STAB.sw, pos, 'core')) cells[STAB.sw][pos] = { value, src: 'core' };
    });

    const stageDef = profile.stages[stage];
    if (!stageDef) {
        problems.push({ code: 'UNKNOWN_STAGE', origin: 'stage', text: `Stage "${stage}" does not exist` });
    } else {
        for (const sw of Object.keys(stageDef)) {
            stageDef[sw].forEach((value, pos) => {
                if (value === null || value === undefined || !target(sw, pos, 'stage')) return;
                if (cells[sw][pos]) {
                    problems.push({ code: 'STAGE_ON_CORE', sw, pos, origin: 'stage', text: `Stage "${stage}" tries to change core cell ${sw} position ${pos}; ignored` });
                    return;
                }
                cells[sw][pos] = { value, src: 'stage' };
            });
        }
    }

    for (const sw of Object.keys(overrides)) {
        for (const key of Object.keys(overrides[sw])) {
            const pos = Number(key);
            if (!target(sw, pos, 'user')) continue;
            const value = overrides[sw][key];
            cells[sw][pos] = value === null ? null : { value, src: 'user' };
        }
    }
    return { stage, cells, problems };
}

// except: a mode that does not count (ARM on an element with steps takes no channel of that element)
function switchHasMode(cells, sw, except = null) {
    return (cells[sw] || []).some((c) => c && cellModes(c.value).some((id) => id !== except));
}

// RC channel per switch (1-based). The core switches come first: ARM switch = first AUX channel (CH5), then the
// stabilisation switch, then the RTH switch (a switch shared by two core roles keeps its first channel), each where the
// cells have it (coreSwitches(): the pilot may move the core; the stabilisation / RTH switch takes no channel
// when nothing of its role is left). After them every other switch that carries a mode in ANY stage of the profile (or in
// the overrides), in template inventory order - so a switch keeps its channel when the stage changes and the radio's
// mixer never has to move.
// layout (null = as above): { stage, avoid, blocked, pins }, the Custom model (radioWizardKnobs.js assignmentModel) and the knobs of
// a preset (knobs.js knobLayout). Channels are short, so only switches that carry a mode in that stage (with the overrides)
// get one, in inventory order; they leave the channels in avoid free (those a servo, a glider trigger or a logic condition
// reads). The stabilisation and RTH switches give way only to the channels in blocked (reserved.js blockedChannels()), ARM to
// none: ExpressLRS wants it on CH5 (radioWizardKnobs.js reports the clash). layout.reserved: who has them, for the findings.
// pins: { [switch]: channel }, the pilot's own channel of a switch (Custom model): a switch with a channel takes
// its pin, every other one the lowest channel from CH5 on that no pin and (for a switch outside the core) no avoid takes,
// so the others move around a pin without gaps. A pin gives a switch without a mode its channel as well: the radio sends the
// switch there, the FC has no range on it. A pin on an avoid channel or one two switches share is kept as asked and
// reported (validate.js CHANNEL_RESERVED / CHANNEL_TAKEN).
// layout.knobArm: the ARM steps of the knobs and sliders (knobs.js knobArms()), missing = none. With ARM on an element with
// steps the ARM channel is ARM_CHANNEL_KEY, first in the order; the element has a channel only for its other modes.
export function channelMap(template, profile, overrides = {}, layout = null) {
    const order = [];
    const add = (sw) => { if (sw && !order.includes(sw)) order.push(sw); };
    const stages = layout ? [layout.stage] : Object.keys(profile.stages);
    const resolved = stages.map((stage) => resolveAssignment(template, profile, stage, overrides).cells);
    // the roles as the first stage has them (the Custom model has one; the stages of a profile share the core, validate.js
    // CORE_DIFFERS)
    const roles = coreSwitches(template, profile, resolved[0] || resolveAssignment(template, profile, 'none', overrides).cells, (layout && layout.knobArm) || []);
    // ARM on a button pair: both buttons share the ARM channel (the arm lock's, edgetxBasics.js), the first one
    // stands for it in the order
    const pair = roles.pair || [];
    const arm = roles.stepped ? ARM_CHANNEL_KEY : roles.arm;
    const core = [arm, roles.stab, roles.rth].filter(Boolean);
    core.forEach(add);

    const used = new Set();
    resolved.forEach((cells) => {
        Object.keys(cells).forEach((sw) => { if (switchHasMode(cells, sw, roles.stepped ? BOX.ARM : null)) used.add(sw); });
    });
    const pins = (layout && layout.pins) || {};
    const pinOf = (sw) => (Number.isInteger(pins[sw]) ? pins[sw] : null);
    template.inventory.filter((e) => isSwitch(e) && (used.has(e.name) || pinOf(e.name) !== null) && !pair.includes(e.name)).forEach((e) => add(e.name));

    const pinned = new Set(order.map(pinOf).filter((ch) => ch !== null));
    const map = {};
    let next = FIRST_AUX_CHANNEL;
    const taken = (sw) => {
        if (!layout || sw === arm) return [];
        return (core.includes(sw) ? layout.blocked : layout.avoid) || [];
    };
    order.forEach((sw) => {
        if (pinOf(sw) !== null) {
            map[sw] = pinOf(sw);
            return;
        }
        while (pinned.has(next) || taken(sw).includes(next)) next++;
        map[sw] = next++;
    });
    pair.forEach((sw) => { map[sw] = map[roles.arm]; });
    return map;
}

// Mode ranges for one stage. Per switch and mode, consecutive positions holding that mode merge
// into one range; outermost positions reach 900 / 2100. Sorted by channel, start, id.
export function buildModeRanges(template, profile, stage, overrides = {}, layout = null) {
    const assignment = resolveAssignment(template, profile, stage, overrides);
    const channels = channelMap(template, profile, overrides, layout);
    const elements = switchMap(template);
    const ranges = [];
    // ARM on an element with steps: the arm lock's two levels, as on a 2-position switch
    const place = armPlace(template, assignment.cells, (layout && layout.knobArm) || []);
    const stepped = Boolean(place && place.stepped);
    if (stepped) {
        ranges.push({
            id: BOX.ARM, auxChannelIndex: channels[ARM_CHANNEL_KEY] - FIRST_AUX_CHANNEL, range: { start: 1500, end: 2100 },
            channel: channels[ARM_CHANNEL_KEY], sw: place.sw, fromPos: place.pos, toPos: place.pos,
        });
    }

    for (const sw of Object.keys(channels)) {
        const cells = assignment.cells[sw];
        if (!cells) continue;
        const element = elements.get(sw);
        const edges = positionEdges(element);
        const ids = [];
        cells.forEach((c) => { if (c) cellModes(c.value).forEach((id) => { if (!ids.includes(id)) ids.push(id); }); });

        for (const id of ids) {
            if (stepped && id === BOX.ARM) continue;
            let p = 0;
            while (p < cells.length) {
                if (!cells[p] || !cellModes(cells[p].value).includes(id)) { p++; continue; }
                let q = p;
                while (q + 1 < cells.length && cells[q + 1] && cellModes(cells[q + 1].value).includes(id)) q++;
                // the second button of an ARM pair gives the same range on the same channel: once
                const same = (r) => r.id === id && r.channel === channels[sw] && r.range.start === edges[p] && r.range.end === edges[q + 1];
                if (ranges.some(same)) { p = q + 1; continue; }
                ranges.push({
                    id,
                    auxChannelIndex: channels[sw] - FIRST_AUX_CHANNEL,
                    range: { start: edges[p], end: edges[q + 1] },
                    channel: channels[sw],
                    sw,
                    fromPos: p,
                    toPos: q,
                });
                p = q + 1;
            }
        }
    }
    ranges.sort((a, b) => a.channel - b.channel || a.range.start - b.range.start || a.id - b.id);
    return { stage, channels, assignment, ranges };
}

// Strip to exactly the FC.MODE_RANGES entry shape used by MSPHelper.
export function toFcModeRanges(ranges) {
    return ranges.map((r) => ({ id: r.id, auxChannelIndex: r.auxChannelIndex, range: { start: r.range.start, end: r.range.end } }));
}
