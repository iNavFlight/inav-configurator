'use strict';

// Template, profile, stage and the pilot's overrides -> switch assignment, RC channels and INAV mode ranges

import { ACRO, BOX } from './modes.js';
import { isSwitch } from './templates.js';
import { positionEdges, FIRST_AUX_CHANNEL } from './ranges.js';

// ACRO yields none
export function cellModes(value) {
    if (value === null || value === undefined || value === ACRO) {
        return [];
    }
    return (Array.isArray(value) ? value : [value]).filter((v) => v !== null && v !== ACRO);
}

// The proposal only: where ARM really sits is armPlace() of the cells
export function armPair(profile) {
    const pair = profile && profile.core && profile.core.ARM && profile.core.ARM.pair;
    return Array.isArray(pair) && pair.length === 2 ? pair : null;
}

// The ARM channel while ARM sits on an element with steps: it carries the arm lock's output and belongs to no switch
export const ARM_CHANNEL_KEY = 'ARM';

const armCells = (template, cells) => template.inventory.flatMap((element) => (cells[element.name] || [])
    .flatMap((cell, pos) => (cell && cellModes(cell.value).includes(BOX.ARM) ? [{ sw: element.name, pos, element }] : [])));

export function armCountText(template, cells, knobArm = []) {
    const at = [...armCells(template, cells), ...knobArm].map(({ sw }) => sw);
    const names = [...new Set(at)];
    if (!at.length) return 'ARM is assigned to no position; it must be exactly one';
    if (at.length === 1) return `ARM is left on the push button ${at[0]} alone; it must be on both buttons of a pair or on exactly one other position`;
    if (names.length === 1) return `ARM is assigned to ${at.length} positions of ${names[0]}; it must be exactly one`;
    return `ARM is assigned to ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}; it must be exactly one position`;
}

// Null when ARM sits nowhere or on several positions that are no pair. A pair = the pressed position of exactly two
// different push buttons. stepped: an element with steps does not feed the ARM channel, which ExpressLRS sends as one bit;
// the radio's arm lock does, and the element's other modes go on a channel of its own.
// Whether the place is allowed is up to validate.js.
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

// The switches of the three core roles as the cells have them, where the pilot moved them from the proposal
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

// overrides: { [switch]: { [positionIndex]: value } }, applied last and to every cell, core included; null clears a cell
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
    (armPair(profile) || [ARM.sw]).forEach((sw) => {
        if (target(sw, ARM.pos, 'core')) cells[sw][ARM.pos] = { value: BOX.ARM, src: 'core' };
    });
    if (RTH && target(RTH.sw, RTH.pos, 'core')) cells[RTH.sw][RTH.pos] = { value: BOX.NAV_RTH, src: 'core' };
    STAB?.modes.forEach((value, pos) => {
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

function switchHasMode(cells, sw, except = null) {
    return (cells[sw] || []).some((c) => c && cellModes(c.value).some((id) => id !== except));
}

// RC channel per switch: ARM on CH5, then the stabilisation switch, the RTH switch and every other switch that carries a
// mode in any stage of the profile, in inventory order, so a switch keeps its channel when the stage changes.
// layout: for the Custom model and a preset with knobs
//   stage    only switches with a mode in this stage get a channel
//   avoid    channels a servo rule or a logic condition reads: left free, except by the core
//   blocked  left free by the stabilisation and RTH switches as well; ARM stays on CH5, which ExpressLRS wants
//   pins     { [switch]: channel } chosen by the pilot, for a switch without a mode too. Kept even when it clashes;
//            validate.js reports that.
//   knobArm  ARM steps of knobs and sliders
export function channelMap(template, profile, overrides = {}, layout = null) {
    const order = [];
    const add = (sw) => { if (sw && !order.includes(sw)) order.push(sw); };
    const stages = layout ? [layout.stage] : Object.keys(profile.stages);
    const resolved = stages.map((stage) => resolveAssignment(template, profile, stage, overrides).cells);
    // the stages of a profile share the core (validate.js CORE_DIFFERS), so the first one stands for all
    const roles = coreSwitches(template, profile, resolved[0], (layout && layout.knobArm) || []);
    // Both buttons of a pair share the ARM channel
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

export function modeRuns(sets) {
    const runs = [];
    new Set(sets.flat()).forEach((id) => sets.forEach((set, pos) => {
        if (!set.includes(id)) return;
        const last = runs[runs.length - 1];
        if (last && last.id === id && last.to === pos - 1) last.to = pos;
        else runs.push({ id, from: pos, to: pos });
    }));
    return runs;
}

// Consecutive positions holding the same mode merge into one range; the outermost ones reach 900 / 2100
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
        for (const { id, from, to } of modeRuns(cells.map((c) => (c ? cellModes(c.value) : [])))) {
            const range = { start: edges[from], end: edges[to + 1] };
            // ARM of an element with steps is above; the second button of an ARM pair gives the same range on the same channel: once
            const same = (r) => r.id === id && r.channel === channels[sw] && r.range.start === range.start && r.range.end === range.end;
            if ((stepped && id === BOX.ARM) || ranges.some(same)) continue;
            ranges.push({ id, auxChannelIndex: channels[sw] - FIRST_AUX_CHANNEL, range, channel: channels[sw], sw, fromPos: from, toPos: to });
        }
    }
    ranges.sort((a, b) => a.channel - b.channel || a.range.start - b.range.start || a.id - b.id);
    return { stage, channels, assignment, ranges };
}

// Strip to exactly the FC.MODE_RANGES entry shape used by MSPHelper.
export function toFcModeRanges(ranges) {
    return ranges.map((r) => ({ id: r.id, auxChannelIndex: r.auxChannelIndex, range: { start: r.range.start, end: r.range.end } }));
}
