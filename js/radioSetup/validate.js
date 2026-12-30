'use strict';

// Findings for a wizard proposal. Each finding: { level: 'error' | 'warn' | 'info', code, text }.
// Pure, no DOM/FC dependencies.

import { BOX, modeById, modeName as name, LATCH_REQUIRED } from './modes.js';
import { isLatching, isSwitch } from './templates.js';
import {
    positionMicros, positionRanges, MIN_MARGIN_US, CHANNEL_RANGE_MIN, CHANNEL_RANGE_MAX,
    CHANNEL_RANGE_STEP_WIDTH, RC_CHANNEL_COUNT, FIRST_AUX_CHANNEL, MAX_MODE_ACTIVATION_CONDITION_COUNT,
} from './ranges.js';
import { buildModeRanges, cellModes, armPlace, armCountText, coreSwitches } from './radioSetup.js';
import { TUNE_MODES } from './edgetxBasics.js';
import { reservedUsers, softOnly } from './reserved.js';

const CORE_MODE_IDS = Object.freeze([BOX.ARM, BOX.NAV_RTH, BOX.ANGLE, BOX.MANUAL]);

const PROBLEM_LEVEL = Object.freeze({ STAGE_ON_CORE: 'warn' });

function overlaps(a, b) {
    return a.range.start < b.range.end && b.range.start < a.range.end;
}

// ARM on an element with steps that carries a tuning mode as well: the arm lock wants the element seen out of its ARM step
// without one (edgetxBasics.js "ARM on a step"). ids: the modes of the element
export function armTuneFindings(sw, ids) {
    return TUNE_MODES.filter((id) => ids.includes(id)).map((id) => ({
        level: 'error', code: 'ARM_TUNE',
        text: `ARM and ${name(id)} are both on ${sw}: the arm lock needs the throttle down and no tuning mode on. Give ${name(id)} another switch`,
    }));
}

// Overlapping ranges on one channel that must not overlap: ARM together with any other mode,
// two modes of the same exclusive group, or the same mode twice.
export function validateRanges(ranges) {
    const out = [];
    for (let i = 0; i < ranges.length; i++) {
        const a = ranges[i];
        const range = a.range;
        if (range.start >= range.end || range.start < CHANNEL_RANGE_MIN || range.end > CHANNEL_RANGE_MAX
            || (range.start - CHANNEL_RANGE_MIN) % CHANNEL_RANGE_STEP_WIDTH !== 0
            || (range.end - CHANNEL_RANGE_MIN) % CHANNEL_RANGE_STEP_WIDTH !== 0) {
            out.push({ level: 'error', code: 'BAD_RANGE', text: `${name(a.id)} range ${range.start}-${range.end} is not a usable 25 us step range within 900-2100` });
        }
        for (let j = i + 1; j < ranges.length; j++) {
            const b = ranges[j];
            if (a.auxChannelIndex !== b.auxChannelIndex || !overlaps(a, b)) continue;
            const where = `CH${a.auxChannelIndex + FIRST_AUX_CHANNEL}`;
            const ga = modeById(a.id)?.exclusive;
            const gb = modeById(b.id)?.exclusive;
            if (a.id === b.id) {
                out.push({ level: 'warn', code: 'OVERLAP_DUPLICATE', text: `${name(a.id)} has two overlapping ranges on ${where}` });
            } else if (a.id === BOX.ARM || b.id === BOX.ARM) {
                out.push({ level: 'error', code: 'OVERLAP_ARM', text: `ARM overlaps ${name(a.id === BOX.ARM ? b.id : a.id)} on ${where}: arming must not switch another mode` });
            } else if (ga && ga === gb) {
                out.push({ level: 'error', code: 'OVERLAP_EXCLUSIVE', text: `${name(a.id)} and ${name(b.id)} overlap on ${where}; they exclude each other` });
            }
        }
    }
    return out;
}

// Every mode on a switch
export const switchModes = (cells, sw) => (cells[sw] || []).flatMap((cell) => (cell ? cellModes(cell.value) : []));

// Findings for one stage. layout as in channelMap().
export function validateStage(template, profile, stage, overrides = {}, layout = null) {
    const built = buildModeRanges(template, profile, stage, overrides, layout);
    const { cells, problems } = built.assignment;
    const elements = new Map(template.inventory.map((e) => [e.name, e]));
    const out = problems.map((p) => ({ level: PROBLEM_LEVEL[p.code] || 'error', code: p.code, text: p.text }));

    // The proposal's stabilisation switch (a check of the profile; the pilot may put the modes anywhere)
    const { STAB } = profile.core;
    if (STAB && elements.get(STAB.sw)?.type !== '3pos') {
        out.push({ level: 'error', code: 'STAB_NOT_3POS', text: `Stabilisation switch ${STAB.sw} must be a 3-position switch` });
    }
    if (!STAB && !coreSwitches(template, profile, cells).stab) {
        out.push({ level: 'warn', code: 'NO_STAB', text: 'No switch carries ANGLE, HORIZON or MANUAL: without one of them the model flies in ACRO' });
    }

    let armPositions = 0;
    const unverified = new Set();
    // ARM on a button pair (armPlace(): the pressed position of exactly two push buttons, wherever the pilot put them):
    // one ARM; the arm lock makes it a toggle that holds its state, the only exception to "ARM on a latching switch".
    // The core is no lock: every rule below is a check of what the cells hold.
    // ARM on a step of a knob or slider counts as well (layout.knobArm); any position that holds itself is fine.
    const knobArm = (layout && layout.knobArm) || [];
    const place = armPlace(template, cells, knobArm);
    armPositions += knobArm.length;
    const pair = place && place.pair;
    const onPair = (sw, cell) => Boolean(pair) && pair.includes(sw) && Boolean(cell);
    for (const sw of Object.keys(cells)) {
        const element = elements.get(sw);
        cells[sw].forEach((cell) => {
            const ids = cell ? cellModes(cell.value) : [];
            if (ids.length && element.verified === false) unverified.add(sw);
            ids.forEach((id) => {
                if (!modeById(id)) {
                    out.push({ level: 'error', code: 'UNKNOWN_MODE', text: `${sw}: unknown box permanent id ${id}` });
                }
                if (id === BOX.ARM && onPair(sw, cell)) {
                    if (sw === pair[0]) armPositions++;
                    if (element.type !== 'momentary') {
                        out.push({ level: 'error', code: 'ARM_NOT_LATCHING', text: `ARM pair ${pair.join(' + ')}: ${sw} (${element.type}) is no push button` });
                    }
                } else if (id === BOX.ARM) {
                    armPositions++;
                    if (!isLatching(element) && element.type !== '6pos') {
                        out.push({ level: 'error', code: 'ARM_NOT_LATCHING', text: `ARM on ${sw} (${element.type}): ARM must sit on an element that holds its position (switch, knob or slider) or on a pair of push buttons` });
                    }
                    // The channel of a multi-position switch does not carry its ARM, so validateRanges() cannot see it
                    if (element.type === '6pos' && ids.length > 1) {
                        out.push({ level: 'error', code: 'OVERLAP_ARM', text: `ARM shares a position of ${sw} with ${ids.filter((other) => other !== BOX.ARM).map(name).join(', ')}: arming must not switch another mode` });
                    }
                } else if (LATCH_REQUIRED.includes(id) && !isLatching(element) && !element.holds) {
                    out.push({ level: 'warn', code: 'NEEDS_LATCHING', text: `${name(id)} on ${sw} (${element.type}) does not hold its state; use a latching switch` });
                }
            });
        });
    }
    if (armPositions !== 1) {
        out.push({ level: 'error', code: 'ARM_COUNT', text: armCountText(template, cells, knobArm) });
    }
    // By hand the pilot can set up neither the arm lock nor a channel that arms in this one step (customRadios.js
    // transcribeRows()). An Ethos row has no EdgeTX file, but a model with the lock (ethosModel.js)
    if (place && place.stepped && template.noModelFile && !template.ethos) {
        out.push({
            level: 'error', code: 'ARM_NO_MODEL_FILE',
            text: `ARM on ${place.sw} needs the arm lock of the model file, and this radio has no model file. Put ARM on a 2- or 3-position switch that stays in place`,
        });
    }
    if (place && place.stepped) out.push(...armTuneFindings(place.sw, switchModes(cells, place.sw)));
    // The pair's channel carries the arm lock's output, not the buttons: the pressed position of both is ARM alone, the
    // released one free (a mode there would follow armed / disarmed, not the button).
    if (pair) {
        pair.forEach((sw) => (cells[sw] || []).forEach((cell, pos) => {
            const pressed = pos === place.pos;
            const fits = pressed ? Boolean(cell) && cell.value === BOX.ARM : !cell || cellModes(cell.value).length === 0;
            if (!fits) {
                out.push({ level: 'error', code: 'ARM_PAIR', text: `ARM pair ${pair.join(' + ')}: ${sw} position ${pos} must ${pressed ? 'arm' : 'stay free'}` });
            }
        }));
    }

    // No RTH switch: a warning, not an error (a model without one is the pilot's decision). The FC's
    // failsafe still returns home on a lost link (failsafe_procedure), and a model without GPS has no NAV RTH at all.
    const rthCells = Object.keys(cells).some((sw) => cells[sw].some((cell) => cell && cellModes(cell.value).includes(BOX.NAV_RTH)));
    if (!rthCells) {
        out.push({ level: 'warn', code: 'NO_RTH', text: 'No switch position carries NAV RTH: the model can only return home through the failsafe' });
    }

    // The pilot's own channels (layout.pins): one channel per switch (a button pair shares one), none that something else uses
    const pins = (layout && layout.pins) || {};
    const owners = new Map();
    Object.keys(built.channels).forEach((sw) => {
        if (pair && pair.includes(sw) && sw !== pair[0]) return;
        const ch = built.channels[sw];
        owners.set(ch, (owners.get(ch) || []).concat(sw));
    });
    owners.forEach((list, ch) => {
        if (list.length > 1) out.push({ level: 'error', code: 'CHANNEL_TAKEN', text: `CH${ch} is given to ${list.join(' and ')}; every switch needs its own channel` });
    });
    Object.keys(built.channels).forEach((sw) => {
        if (!Number.isInteger(pins[sw])) return;
        // Without a mode the switch may feed a servo rule or logic condition; that is what such a channel is for
        if (!(cells[sw] || []).some((cell) => cell)) {
            const user = reservedUsers(layout.reserved, pins[sw]);
            out.push({ level: 'info', code: 'CHANNEL_WITHOUT_MODE', text: `${sw} sends CH${pins[sw]} without a mode on it${user ? `, for: ${user}` : ''}` });
        } else if (built.channels[sw] === pins[sw] && ((layout && layout.avoid) || []).includes(pins[sw]) && !softOnly(layout.reserved, pins[sw])) {
            const user = reservedUsers(layout.reserved, pins[sw]) || 'a servo rule or a logic condition';
            out.push({
                level: 'error', code: 'CHANNEL_RESERVED', text: `${sw}: CH${pins[sw]} is already used by ${user}`,
                i18n: { key: 'auxiliaryRadioWizardKnob_CHANNEL_RESERVED', params: [sw, String(pins[sw]), user] },
            });
        }
        if (pins[sw] < FIRST_AUX_CHANNEL || pins[sw] > RC_CHANNEL_COUNT) {
            out.push({ level: 'error', code: 'BAD_CHANNEL', text: `${sw} is set to CH${pins[sw]}, outside CH${FIRST_AUX_CHANNEL}-CH${RC_CHANNEL_COUNT}` });
        }
    });

    const armRange = built.ranges.find((r) => r.id === BOX.ARM);
    if (armRange && armRange.channel !== FIRST_AUX_CHANNEL) {
        out.push({ level: 'warn', code: 'ARM_NOT_FIRST_AUX', text: `ARM sits on CH${armRange.channel}, expected CH${FIRST_AUX_CHANNEL}` });
        // ExpressLRS sends CH5 as one bit (presets.js, elrs.js): another switch there keeps only its two ends
        const first = Object.keys(built.channels).find((sw) => built.channels[sw] === FIRST_AUX_CHANNEL);
        const element = first && elements.get(first);
        if (element && element.positions.length > 2) {
            out.push({ level: 'warn', code: 'CH5_ONE_BIT', text: `${first} sits on CH${FIRST_AUX_CHANNEL}, which ExpressLRS sends as one bit: only its two ends arrive` });
        }
    }

    const maxChannel = Math.max(0, ...Object.values(built.channels));
    if (maxChannel > RC_CHANNEL_COUNT) {
        out.push({ level: 'error', code: 'TOO_MANY_CHANNELS', text: `Needs CH${maxChannel}, only ${RC_CHANNEL_COUNT} RC channels (${RC_CHANNEL_COUNT - FIRST_AUX_CHANNEL + 1} AUX) available` });
    }
    if (built.ranges.length > MAX_MODE_ACTIVATION_CONDITION_COUNT) {
        out.push({ level: 'error', code: 'TOO_MANY_RANGES', text: `${built.ranges.length} mode ranges, the FC holds ${MAX_MODE_ACTIVATION_CONDITION_COUNT}` });
    }

    // Every position's output must sit inside its own range with a margin.
    // (ARM on an element with steps does not come from its position but from the arm lock)
    for (const sw of new Set(built.ranges.filter((r) => built.channels[r.sw] === r.channel).map((r) => r.sw))) {
        const element = elements.get(sw);
        const us = positionMicros(element);
        positionRanges(element).forEach((r, p) => {
            if (us[p] - r.start < MIN_MARGIN_US || r.end - us[p] < MIN_MARGIN_US) {
                out.push({ level: 'error', code: 'MARGIN', text: `${sw} position ${p} (${us[p]} us) is closer than ${MIN_MARGIN_US} us to its range ${r.start}-${r.end}` });
            }
        });
    }

    out.push(...validateRanges(built.ranges));

    unverified.forEach((sw) => {
        out.push({ level: 'info', code: 'UNVERIFIED', text: `${sw} is used but not verified: ${elements.get(sw).verifyNote || 'no note'}` });
    });
    return out;
}

function coreSignature(ranges) {
    return ranges.filter((r) => CORE_MODE_IDS.includes(r.id))
        .map((r) => `${r.id}@${r.auxChannelIndex}:${r.range.start}-${r.range.end}`)
        .sort()
        .join('|');
}

// Findings over all stages of a profile: per-stage findings (with stage), plus CORE_DIFFERS when
// the ranges of the core modes (ARM, NAV RTH, ANGLE, MANUAL) are not identical in every stage.
export function validateProfile(template, profile, overrides = {}, layout = null) {
    const out = [];
    const stages = Object.keys(profile.stages);
    let reference = null;
    for (const stage of stages) {
        validateStage(template, profile, stage, overrides, layout).forEach((f) => out.push({ ...f, stage }));
        const sig = coreSignature(buildModeRanges(template, profile, stage, overrides, layout).ranges);
        if (reference === null) {
            reference = { stage, sig };
        } else if (sig !== reference.sig) {
            out.push({ level: 'error', code: 'CORE_DIFFERS', stage, text: `Core modes in stage "${stage}" differ from stage "${reference.stage}"` });
        }
    }
    if (!template.inventory.some(isSwitch)) {
        out.push({ level: 'error', code: 'NO_SWITCHES', text: `${template.id} has no switches` });
    }
    return out;
}
