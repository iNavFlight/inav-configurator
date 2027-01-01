'use strict';

// The preset models "Maiden & Tuning" and "Flight & Navigation": several modes share one channel, each switch
// combination gives it one fixed value (level). Background: docs/development/radio-wizard.md
//
// A level is one mix line "MAX x weight" with REPLACE, so the last active line of a channel wins (EdgeTX
// mixer.cpp:945-986, 1070-1081) and the highest priority sits at the bottom.
// Safety: NAV LAUNCH sits on CH6 below MANUAL and RTH, because in INAV a running launch keeps RTH from engaging
// (navigation.c:6134-6145). Navigation, RTH and LAUNCH levels carry ANGLE, so the aircraft levels itself when the
// navigation mode cannot engage (no GPS, no home).

import { BOX, MODES, modeById, modeName } from './modes.js';
import { findElement } from './templates.js';
import { PROFILES, presetProfile } from './profiles.js';
import { resolveAssignment, cellModes, modeRuns, armPair, armPlace, armCountText } from './radioSetup.js';
import { validateRanges, armTuneFindings, switchModes } from './validate.js';
import { MIN_MARGIN_US, FIRST_AUX_CHANNEL, RC_CHANNEL_COUNT, MAX_MODE_ACTIVATION_CONDITION_COUNT } from './ranges.js';
import {
    EDGETX_BOARDS, EDGETX_STICK_SOURCES, DEFAULT_MODEL_NAME, DEFAULT_RCMAP, parseRcmap, cleanName,
    modelText, modelTarget, knobMixes, modelBoard, edgetxSwitchPosition, armStep, MAX_LOGICAL_SWITCHES, MAX_MIXES,
} from './edgetxModel.js';
import { coreReservedFinding, blockedChannels } from './reserved.js';
import { basics, basicsSchemaBlocks, TUNE_MODES } from './edgetxBasics.js';
import { ELRS_MODES, ELRS_SWITCH_LAST_CHANNEL, levelMicros } from './elrs.js';
// knobs.js imports this file as well; both only use the other's exports inside functions
import { KNOB_SOURCES, stepThresholds } from './knobs.js';
import { ETHOS_RADIOS } from './radios.js';

export const PRESETS = Object.freeze(['maidenTuning', 'flightNav']);
export const PRESET_STAGE = Object.freeze({ maidenTuning: 'proving', flightNav: 'mission' });

// Mix weights (%) per level count, each in the middle of a bin of an ELRS Hybrid switch channel
export const LEVEL_WEIGHTS = Object.freeze({
    2: Object.freeze([-100, 100]),
    3: Object.freeze([-100, 0, 100]),
    4: Object.freeze([-100, -44, 44, 100]),
    5: Object.freeze([-100, -44, 0, 44, 100]),
    6: Object.freeze([-100, -44, -15, 15, 44, 100]),
});
// INAV range edges in us: level i owns [edges[i], edges[i + 1]). Between two levels the edge is the point of INAV's
// 25 us grid nearest the middle of their Hybrid values.
export const LEVEL_EDGES = Object.freeze({
    2: Object.freeze([900, 1500, 2100]),
    3: Object.freeze([900, 1250, 1750, 2100]),
    4: Object.freeze([900, 1150, 1500, 1875, 2100]),
    5: Object.freeze([900, 1150, 1400, 1625, 1875, 2100]),
    6: Object.freeze([900, 1150, 1350, 1500, 1650, 1875, 2100]),
});
const MAX_LEVELS = 6;
// Seven levels, only on the mode channel CH6: the seventh is the centre of ELRS "7pos". 25 us to the edges is the most
// that seven levels allow on the 25 us grid.
export const MODE_LEVELS_7 = Object.freeze({
    weights: Object.freeze([-100, -44, -16, 0, 16, 44, 100]),
    edges: Object.freeze([900, 1150, 1350, 1475, 1550, 1650, 1875, 2100]),
});
const MODE_MAX_LEVELS = 7;
const MODE_MIN_MARGIN_US = 25;

// Voice files are named <voice id><sound>.wav: 6 characters at most
export const SOUND_FILES = Object.freeze({
    [BOX.MANUAL]: 'manmod',
    [BOX.ANGLE]: 'angmod',
    [BOX.NAV_CRUISE]: 'navcrs',
    [BOX.NAV_WP]: 'navwp',
    [BOX.NAV_POSHOLD]: 'navpos',
    [BOX.NAV_RTH]: 'navrth',
    [BOX.NAV_LAUNCH]: 'lncmod',
    [BOX.OSD_ALT_1]: 'osd1',
    [BOX.OSD_ALT_2]: 'osd2',
    [BOX.OSD_ALT_3]: 'osd3',
    [BOX.OSD_OFF]: 'osdoff',
    [BOX.AUTO_LEVEL_TRIM]: 'altrim',
    [BOX.SERVO_AUTOTRIM]: 'satrim',
    [BOX.AUTO_TUNE]: 'autotn',
});
export const ACRO_SOUND = 'acrmod';

// The YAML keys this generator may write, from the schema of each board in radio/src/storage/yaml/ (EdgeTX v2.12.5 and
// v2.12.6)
const COMMON_KEYS = Object.freeze({
    header: ['name'],
    timers: ['swtch', 'mode', 'name'],
    mixData: ['destCh', 'srcRaw', 'mltpx', 'weight', 'swtch'],
    limitData: ['name'],
    logicalSw: ['func', 'def', 'andsw', 'delay', 'duration'],
    customFn: ['swtch', 'func', 'def'],
    flightModeData: ['trim', 'name', 'swtch'],
    switchWarning: ['pos'],
    gvars: ['name', 'min', 'max', 'popup'],
});
const WITH_FUNCTION_SWITCHES = Object.freeze({ ...COMMON_KEYS, customSwitches: null, cfsGroupOn: null });
const PRESET_SCHEMA_KEYS = Object.freeze({
    x10: Object.freeze({ ...COMMON_KEYS }),
    gx12: WITH_FUNCTION_SWITCHES,
    pocket: Object.freeze({ ...COMMON_KEYS }),
    tx16smk3: WITH_FUNCTION_SWITCHES,
    tx15: WITH_FUNCTION_SWITCHES,
    t15: WITH_FUNCTION_SWITCHES,
    t15pro: WITH_FUNCTION_SWITCHES,
    t15h7: WITH_FUNCTION_SWITCHES,
    boxer: Object.freeze({ ...COMMON_KEYS }),
});

// EdgeTX dataconstants.h
const MAX_CUSTOM_FUNCTIONS = 64;
const MAX_CONDITIONS = 4;       // of one line, each beyond the first a logical switch
export const FIRST_FREE_CHANNEL = 7;

// Preset definitions: the switch positions of the stages in profiles.js, packed onto fewer channels. Channel kinds:
//   direct: the switch itself is the mix source, its positions are the levels
//   levels: levels low to high, base = the level without any active line, lines in rising priority
//   knob:   a knob cut into equal steps, one level each
//   tuning: 'select' = Adj P, the parameter of the in-flight tuning; 'value' = Adj V, +100 / 0 / -100
// The conditions of a line (all must hold) are switch positions [switch, positionIndex], ARMED (the radio sends ARM),
// CHOSEN (a tuning parameter is chosen), LEFT (the line's first position was left in flight since arming) and BEFORE
// (not LEFT).
//
// LEFT / BEFORE let one position be NAV LAUNCH before the launch and a navigation mode after it. In flight, not just
// armed: on the ground a navigation mode with automatic throttle would start the motor (inav mixer.c:975-1007).
const lv = (modes, say) => Object.freeze({ modes: Object.freeze(modes), say });
const at = (sw, pos) => Object.freeze([sw, pos]);
// The position of a navigation mode on a line that takes the tuning modes away (made by tuningOff()): AUTO TUNE, AUTO
// LEVEL TRIM and SERVO AUTOTRIM would learn from the autopilot's turns
const holding = (sw, pos) => Object.freeze([sw, pos, true]);
// fallback: a line of the mode channel that only gives the ANGLE level for a navigation mode on another channel
const line = (when, level, rth = false, fallback = false) => Object.freeze({ when: Object.freeze(when), level, rth, fallback });
export const ARMED = '@armed';
export const CHOSEN = '@chosen';
const LEFT = '@left';
const BEFORE = '!@left';

// CH6 levels, low to high: ANGLE and every level above it carry ANGLE, so ANGLE is one range
const LV_RTH = lv([BOX.NAV_RTH, BOX.ANGLE]);
const LV_LAUNCH = lv([BOX.NAV_LAUNCH, BOX.ANGLE]);
const LV_NAV = Object.freeze([lv([BOX.MANUAL]), lv([], ACRO_SOUND), lv([BOX.ANGLE]), lv([BOX.NAV_POSHOLD, BOX.ANGLE]), LV_LAUNCH, LV_RTH]);
// Priority: ACRO < ANGLE for the positions of navigation modes on another channel < POSHOLD < LAUNCH < MANUAL < RTH
const navLines = (c, poshold, launch, elsewhere = []) => [line([c.s1], 1), ...elsewhere.map((pos) => line([pos], 2, false, true)),
    line(poshold, 3), line(launch, 4), line([c.s2], 0), line([c.rth], 5, true)];
// The level without a mode is the default layout; the top step also switches the in-flight tuning on
const LV_OSD = Object.freeze([lv([BOX.OSD_OFF]), lv([]), lv([BOX.OSD_ALT_1]), lv([BOX.OSD_ALT_2]), lv([BOX.OSD_ALT_3])]);
export const OSD_KNOB = 'S1';
const OSD_CHANNEL = Object.freeze({ role: 'OSD', name: 'OSD', knob: OSD_KNOB, levels: LV_OSD });
const TUNING_CHANNELS = Object.freeze([
    Object.freeze({ role: 'ADJP', name: 'AdjP', tuning: 'select' }),
    Object.freeze({ role: 'ADJV', name: 'AdjV', tuning: 'value' }),
]);
// MULTI FUNCTION only while the radio sends ARM: disarmed, a second press of more than 3 s would run its EMERG ARM
// (inav fc/multifunction.c:76-114), and the button belongs to the chain of stick commands then.
const multi = (sw) => at(sw, 1);
// CRUISE and WP on another channel without ANGLE: their positions put CH6 on its ANGLE level instead (navLines()
// elsewhere), so every mode has one range and mode_range_logic_operator AND works as OR does
const LV_CRUISE = lv([BOX.NAV_CRUISE]);
const LV_WP = lv([BOX.NAV_WP]);

function coreOf(id) {
    const { ARM, STAB, RTH } = PROFILES[id].core;
    return { arm: ARM.sw, rthSw: RTH.sw, s1: at(STAB.sw, 1), s2: at(STAB.sw, 2), rth: at(RTH.sw, RTH.pos) };
}

function armChannel(c, pair = null) {
    return pair ? { role: 'ARM', name: 'ARM', channel: 5, pair: Object.freeze(pair.slice()) } : { role: 'ARM', name: 'ARM', channel: 5, direct: c.arm };
}

function horusStyle(id, c = { ...coreOf(id), launch: 'SE', tune: 'SC', servo: 'SG', cruise: 'SB', poshold: 'SD', button: 'SH' }) {
    const launch = [at(c.launch, 0)];
    const poshold = [at(c.poshold, 0)];
    const mf = [multi(c.button), ARMED];
    return Object.freeze({
        maidenTuning: Object.freeze([
            armChannel(c),
            { role: 'MODE', name: 'MODE', channel: 6, levels: LV_NAV, base: 2, lines: navLines(c, poshold, launch) },
            { role: 'TUNE', name: 'TUNE', base: 5,
                levels: [lv([BOX.AUTO_LEVEL_TRIM]), lv([BOX.AUTO_LEVEL_TRIM, BOX.SERVO_AUTOTRIM]), lv([BOX.SERVO_AUTOTRIM]),
                    lv([BOX.AUTO_TUNE, BOX.SERVO_AUTOTRIM]), lv([BOX.AUTO_TUNE]), lv([])],
                lines: [line([at(c.tune, 0)], 0), line([at(c.tune, 2)], 4), line([at(c.servo, 0)], 2),
                    line([at(c.tune, 0), at(c.servo, 0)], 1), line([at(c.tune, 2), at(c.servo, 0)], 3), line([CHOSEN], 5)] },
            OSD_CHANNEL,
            ...TUNING_CHANNELS,
        ]),
        flightNav: Object.freeze([
            armChannel(c),
            { role: 'MODE', name: 'MODE', channel: 6, levels: LV_NAV, base: 2,
                lines: navLines(c, poshold, launch, [at(c.cruise, 0), at(c.cruise, 2)]) },
            // ordered so that every mode is one range
            { role: 'FUNC', name: 'FUNC', base: 0,
                levels: [lv([]), LV_CRUISE, lv([BOX.NAV_CRUISE, BOX.MULTI_FUNCTION]), lv([BOX.MULTI_FUNCTION]),
                    lv([BOX.NAV_WP, BOX.MULTI_FUNCTION]), LV_WP],
                lines: [line([at(c.cruise, 0)], 1), line([at(c.cruise, 2)], 5), line(mf, 3), line([...mf, at(c.cruise, 0)], 2),
                    line([...mf, at(c.cruise, 2)], 4)] },
            OSD_CHANNEL,
        ]),
    });
}

// The seventh level is WP: MISSION CHANGE only works together with WP (inav navigation.c:5622-5651), so WP must be able
// to be on with every level of FUNC
const LV_NAV7 = Object.freeze([lv([BOX.MANUAL]), lv([], ACRO_SOUND), lv([BOX.ANGLE]), lv([BOX.NAV_POSHOLD, BOX.ANGLE]),
    lv([BOX.NAV_WP, BOX.ANGLE]), LV_LAUNCH, LV_RTH]);
// ARM on two push buttons pressed together (profiles.js core.ARM.pair). No other function may sit on a button of the
// pair: with one held for it, a single press of the other would disarm.
export const ARM_PAIRS = Object.freeze(Object.fromEntries(Object.keys(PROFILES).filter((id) => armPair(PROFILES[id]))
    .map((id) => [id, Object.freeze(armPair(PROFILES[id]).slice())])));

// nav: the 3-position switch of the navigation modes; button: MULTI FUNCTION; mc: MISSION CHANGE; trim: AUTO LEVEL TRIM
function buttonsStyle(id, nav, button = 'SF', mc = 'SE', trim = at('SE', 1)) {
    const pair = ARM_PAIRS[id] || null;
    const c = coreOf(id);
    const launch = [at(c.rthSw, 0)];
    const arm = armChannel(c, pair);
    return Object.freeze({
        maidenTuning: Object.freeze([
            arm,
            { role: 'MODE', name: 'MODE', channel: 6, levels: LV_NAV, base: 2, lines: navLines(c, [at(nav, 0)], launch) },
            { role: 'TUNE', name: 'TUNE', base: 1, levels: [lv([BOX.AUTO_LEVEL_TRIM]), lv([]), lv([BOX.AUTO_TUNE])],
                lines: [line([trim], 0), line([at(nav, 2)], 2), line([CHOSEN], 1)] },
            OSD_CHANNEL,
            ...TUNING_CHANNELS,
        ]),
        flightNav: Object.freeze([
            arm,
            { role: 'MODE', name: 'MODE', channel: 6, levels: LV_NAV7, base: 2,
                lines: [line([c.s1], 1), line([at(nav, 0)], 2, false, true), line([at(nav, 1)], 3), line([at(nav, 2)], 4),
                    line(launch, 5), line([c.s2], 0), line([c.rth], 6, true)] },
            // CRUISE beats MISSION CHANGE: with CRUISE WP is off, and then MISSION CHANGE does nothing
            { role: 'FUNC', name: 'FUNC', base: 0,
                levels: [lv([]), lv([BOX.MISSION_CHANGE]), lv([BOX.MISSION_CHANGE, BOX.MULTI_FUNCTION]), lv([BOX.MULTI_FUNCTION]),
                    lv([BOX.NAV_CRUISE, BOX.MULTI_FUNCTION]), LV_CRUISE],
                lines: [line([at(mc, 1)], 1), line([multi(button), ARMED], 3), line([multi(button), ARMED, at(mc, 1)], 2),
                    line([at(nav, 0)], 5), line([multi(button), ARMED, at(nav, 0)], 4)] },
            OSD_CHANNEL,
        ]),
    });
}

function pocketStyle(id, button = 'SF') {
    const c = coreOf(id);
    const up = at(c.rthSw, 0);
    return Object.freeze({
        maidenTuning: Object.freeze([
            armChannel(c),
            { role: 'MODE', name: 'MODE', channel: 6, levels: LV_NAV, base: 2, lines: navLines(c, [up, LEFT], [up, BEFORE]) },
            // a chosen parameter takes AUTO TUNE away, not MULTI FUNCTION
            { role: 'FUNC', name: 'FUNC', base: 0,
                levels: [lv([]), lv([BOX.AUTO_TUNE]), lv([BOX.AUTO_TUNE, BOX.MULTI_FUNCTION]), lv([BOX.MULTI_FUNCTION])],
                lines: [line([at('SD', 1)], 1), line([multi(button), ARMED], 3), line([multi(button), ARMED, at('SD', 1)], 2),
                    line([CHOSEN], 0), line([multi(button), ARMED, CHOSEN], 3)] },
            OSD_CHANNEL,
            ...TUNING_CHANNELS,
        ]),
        flightNav: Object.freeze([
            armChannel(c),
            { role: 'MODE', name: 'MODE', channel: 6, levels: LV_NAV, base: 2, lines: navLines(c, [up], [at('SD', 1)]) },
            { role: 'FUNC', name: 'FUNC', base: 0, levels: [lv([]), lv([BOX.MULTI_FUNCTION])], lines: [line([multi(button), ARMED], 1)] },
            OSD_CHANNEL,
        ]),
    });
}

const BUILT_IN_DEFS = {
    horus: horusStyle('horus'),
    gx12: buttonsStyle('gx12', 'SC', 'SH', 'SD', at('SF', 2)),
    pocket: pocketStyle('pocket', 'SE'),
    tx16smk3: horusStyle('tx16smk3'),
    tx15: buttonsStyle('tx15', 'SC'),
    t15: buttonsStyle('t15', 'SD'),
    boxer: pocketStyle('boxer'),
};

export const PRESET_DEFS = Object.freeze({
    ...BUILT_IN_DEFS,
    ...Object.fromEntries(ETHOS_RADIOS.filter((row) => row.layoutOf).map((row) => [row.id, BUILT_IN_DEFS[row.layoutOf]])),
});

// The momentary button of the stick commands (buttonChain())
export const PRESET_BUTTONS = Object.freeze({ horus: 'SH', gx12: 'SH', pocket: 'SE', tx16smk3: 'SH', tx15: 'SF', t15: 'SF', boxer: 'SF' });

// The knobs a preset takes for itself; the pilot's assignment of them applies only to the Custom model
export function presetKnobs(template) {
    const element = findElement(template, OSD_KNOB);
    return element && ['pot', 'slider'].includes(element.type) && (KNOB_SOURCES[template.edgetxBoard] || {})[OSD_KNOB] ? [OSD_KNOB] : [];
}

function error(code, text) {
    return { level: 'error', code, text };
}

// Every level, as INAV receives it in every ELRS mode, must activate exactly its modes and stay minMargin us away from
// the nearest edge where the active modes change. Without modeSets every level counts as different. Neighbouring levels
// with the same modes form one run: on CH5 ELRS sends Mid of a 3-position switch as 1000 us.
// margin null in a problem = wrong range.
export function checkLevelMargins(channel, weights, edges, modeSets = null, minMargin = MIN_MARGIN_US) {
    const key = (i) => (modeSets ? modeSets[i].slice().sort((a, b) => a - b).join(',') : String(i));
    const problems = [];
    weights.forEach((weight, i) => {
        ELRS_MODES.forEach((mode) => {
            const us = levelMicros(weight, channel, mode);
            if (us === null) return;
            const j = edges.findIndex((e, k) => k < weights.length && us >= e && us < edges[k + 1]);
            if (j < 0 || key(j) !== key(i)) {
                problems.push({ level: i, mode, us, margin: null });
                return;
            }
            let a = j;
            let b = j;
            while (a > 0 && key(a - 1) === key(j)) a--;
            while (b < weights.length - 1 && key(b + 1) === key(j)) b++;
            const margin = Math.min(us - edges[a], edges[b + 1] - us);
            if (margin < minMargin) problems.push({ level: i, mode, us, margin });
        });
    });
    return problems;
}

// blocks: { <topKey>: [ [key, ...], ... ] }
export function checkSchemaKeys(board, blocks) {
    const schema = PRESET_SCHEMA_KEYS[board];
    const out = [];
    if (!schema) return [error('SCHEMA_KEY', `No schema for board "${board}"`)];
    Object.keys(blocks).forEach((top) => {
        if (!(top in schema)) {
            out.push(error('SCHEMA_KEY', `${top} is not a key of the ${board} model schema`));
            return;
        }
        if (schema[top] === null) return;
        blocks[top].forEach((keys) => keys.forEach((k) => {
            if (!schema[top].includes(k)) out.push(error('SCHEMA_KEY', `${top}.${k} is not a key of the ${board} model schema`));
        }));
    });
    return out;
}

function sayOf(level) {
    if (level.say !== undefined) return level.say;
    const id = level.modes.find((m) => SOUND_FILES[m]);
    return id === undefined ? null : SOUND_FILES[id];
}

function threshold(weights, i) {
    return Math.round((weights[i] + weights[i + 1]) / 2);
}

// INAV's priority of the modes the mode channel may carry (navigation.c:6213-6285, maintenance-10.x), with NAV LAUNCH
// between MANUAL and the navigation modes. Any other mode is refused there: one level is on at a time, so it would go off
// whenever a higher position wins.
const MODE_RANK = Object.freeze({
    [BOX.NAV_RTH]: 8, [BOX.MANUAL]: 7, [BOX.NAV_LAUNCH]: 6, [BOX.NAV_WP]: 5, [BOX.NAV_POSHOLD]: 4, [BOX.NAV_CRUISE]: 3,
    [BOX.NAV_COURSE_HOLD]: 2, [BOX.ANGLE]: 1, [BOX.HORIZON]: 1,
});
export const isNavigation = (id) => { const m = modeById(id); return Boolean(m) && m.exclusive === 'nav' && id !== BOX.NAV_RTH; };
const isStabilisation = (id) => { const m = modeById(id); return Boolean(m) && m.exclusive === 'stab'; };
const modesKey = (modes) => [...new Set(modes)].sort((a, b) => a - b).join(',');
const uniqueModes = (modes) => [...new Set(modes)];
const withAngle = (modes) => (modes.some((id) => isNavigation(id) || id === BOX.NAV_LAUNCH || id === BOX.NAV_RTH)
    && !modes.some(isStabilisation) ? uniqueModes([...modes, BOX.ANGLE]) : modes.slice());
function positionLines(position, modes) {
    const later = modes.filter(isNavigation);
    const make = (when, set) => ({ when: [position, ...when], set: withAngle(set), rth: false, fallback: false, origin: null });
    return modes.includes(BOX.NAV_LAUNCH) && later.length
        ? [make([LEFT], modes.filter((id) => id !== BOX.NAV_LAUNCH)), make([BEFORE], modes.filter((id) => !later.includes(id)))]
        : [make([], modes)];
}
// Adds the lines that keep the tuning modes off while a navigation mode is on (holds: its positions; not RTH and not
// NAV ALTHOLD): per position one without the tuning modes, and one for each of the channel's other modes it must not
// take away. They go before the lines for a chosen tuning parameter.
function tuningOff(list, baseSet, holds) {
    const tunes = (set) => set.some((id) => TUNE_MODES.includes(id));
    if (!tunes(baseSet) && !list.some((l) => tunes(l.set))) return list;
    const off = (set) => set.filter((id) => !TUNE_MODES.includes(id));
    const same = (w, [sw, pos]) => Array.isArray(w) && w[0] === sw && w[1] === pos;
    const chosen = list.findIndex((l) => l.when.includes(CHOSEN));
    // a tuning mode together with such a position never comes on
    const before = chosen < 0 ? list : list.slice(0, chosen);
    const own = before.filter((l) => !tunes(l.set) || !holds.some((h) => l.when.some((w) => same(w, h))));
    const lines = holds.flatMap(([sw, pos]) => {
        const made = [{ when: [], set: off(baseSet), origin: null }];
        before.forEach((l) => {
            if (l.when.some((w) => Array.isArray(w) && w[0] === sw && w[1] !== pos)) return;
            const when = l.when.filter((w) => !same(w, [sw, pos]));
            const set = off(l.set);
            const under = made.filter((m) => m.when.every((w) => when.some((v) => String(v) === String(w)))).pop();
            if (modesKey(under.set) !== modesKey(set)) made.push({ when, set, origin: l.origin });
        });
        return made.map((m) => ({ when: [...m.when, holding(sw, pos)], set: m.set, rth: false, fallback: false, origin: m.origin }));
    });
    return [...own, ...lines, ...(chosen < 0 ? [] : list.slice(chosen))];
}

const modeLineRank = (l) => (l.rth ? Infinity : Math.max(0, ...l.set.map((id) => MODE_RANK[id] || 0)));

// Levels still used stay where they are; a new mode set takes the place of the level its line had if nothing else uses
// that one; any other goes where it gives the fewest ranges.
function rebuildLevels(c) {
    const needed = [c.baseSet, ...c.list.map((l) => l.set)];
    const keys = new Set(needed.map(modesKey));
    const slots = (c.levels || []).map((l) => ({ level: l, key: modesKey(l.modes) }));
    const fresh = [];
    needed.forEach((set, k) => {
        const key = modesKey(set);
        if (slots.some((s) => s.key === key) || fresh.some((f) => f.key === key)) return;
        fresh.push({ key, set, origin: k > 0 ? c.list[k - 1].origin : null });
    });
    const rest = [];
    fresh.forEach((f) => {
        const slot = Number.isInteger(f.origin) ? slots[f.origin] : null;
        if (slot && !keys.has(slot.key) && !slot.replaced) {
            slots[f.origin] = { level: lv(f.set), key: f.key, replaced: true };
        } else {
            rest.push(f);
        }
    });
    const kept = slots.filter((s) => keys.has(s.key));
    rest.forEach((f) => {
        const near = Number.isInteger(f.origin) ? kept.findIndex((s) => s.key === modesKey(c.levels[f.origin].modes)) + 1 : kept.length;
        let best = null;
        for (let at = 0; at <= kept.length; at++) {
            const sets = kept.slice(0, at).concat([{ level: { modes: f.set } }], kept.slice(at)).map((s) => s.level.modes);
            const score = [modeRuns(sets).length, Math.abs(at - (near > 0 ? near : kept.length))];
            if (!best || score[0] < best.score[0] || (score[0] === best.score[0] && score[1] < best.score[1])) best = { at, score };
        }
        kept.splice(best.at, 0, { level: lv(f.set), key: f.key });
    });
    const index = (set) => kept.findIndex((s) => s.key === modesKey(set));
    return {
        ...c,
        levels: kept.map((s) => s.level),
        base: index(c.baseSet),
        lines: c.list.map((l) => ({ when: l.when, level: index(l.set), rth: Boolean(l.rth), fallback: Boolean(l.fallback) })),
    };
}

// The preset with the pilot's changes ({ sw: { pos: value } }, value null = free). A change that does not fit is an error
// finding, never corrected: the pilot can go on as Custom model.
// A channel that keeps no mode is marked empty: it keeps its number, so the others stay where they are, and is not written.
// rth: the RTH position when the changes moved it, else null. place: armPlace(), null while ARM sits on no place, on
// several or on one button of the preset's pair.
export function applyPresetChanges({ template, profile, stage, channelDefs: defsIn, changes = {}, knobArm = [] }) {
    let channelDefs = defsIn;
    const findings = [];
    const cellsOf = (overrides) => resolveAssignment(template, profile, stage, overrides).cells;
    const base = cellsOf({});
    let cells = cellsOf(changes);
    const modesAt = (all, sw, pos) => (all[sw] && all[sw][pos] ? cellModes(all[sw][pos].value) : []);
    let changed = [];
    Object.keys(cells).forEach((sw) => cells[sw].forEach((_, pos) => {
        const old = modesAt(base, sw, pos);
        const now = modesAt(cells, sw, pos);
        if (modesKey(old) !== modesKey(now)) changed.push({ sw, pos, old, now });
    }));
    let armDef = channelDefs.find((c) => c.role === 'ARM');
    let place = armPlace(template, cells, knobArm);
    if (place && !place.pair && armDef && (armDef.pair || []).includes(place.sw)) place = null;
    // A switch with a navigation mode in every position (SC of the GX12 in Flight & Navigation) holds nothing off: a
    // tuning mode of the pilot's could never come on
    const navigates = (sw, pos) => modesAt(cells, sw, pos).some(isNavigation);
    const holdsOf = () => Object.keys(cells).filter((sw) => !cells[sw].every((_, pos) => navigates(sw, pos)))
        .flatMap((sw) => cells[sw].map((_, pos) => [sw, pos]))
        .filter(([sw, pos]) => navigates(sw, pos) && !modesAt(cells, sw, pos).some((id) => TUNE_MODES.includes(id)));
    const listOf = (c) => c.lines.map((l) => ({ when: l.when.slice(), set: c.levels[l.level].modes.slice(), rth: l.rth, fallback: l.fallback, origin: l.level }));
    const asDefined = (c) => {
        if (!c.levels || !c.lines || !c.levels.some((l) => l.modes.some((id) => TUNE_MODES.includes(id)))) return c;
        const baseSet = c.levels[c.base || 0].modes;
        const list = tuningOff(listOf(c), baseSet, holdsOf());
        const lines = list.map((l) => ({ when: l.when, level: c.levels.findIndex((v) => modesKey(v.modes) === modesKey(l.set)), rth: Boolean(l.rth), fallback: Boolean(l.fallback) }));
        return lines.some((l) => l.level < 0) ? rebuildLevels({ ...c, baseSet, list }) : { ...c, lines };
    };
    if (!changed.length && !knobArm.length) return { defs: channelDefs.map(asDefined), cells, findings, rth: null, place };

    const label = (sw, pos) => {
        const element = findElement(template, sw);
        return `${sw} ${element && element.positions[pos] !== undefined ? element.positions[pos] : pos}`;
    };
    const misfit = (reason, text, params) => findings.push({
        level: 'error', code: 'PRESET_EDIT', reason, text, i18n: { key: `auxiliaryRadioWizardPresetEdit_${reason}`, params },
    });
    const isAt = (w, sw, pos) => Array.isArray(w) && w[0] === sw && (pos === undefined || w[1] === pos);
    const usesSwitch = (c, sw) => c.direct === sw || (c.pair || []).includes(sw) || c.knob === sw
        || (c.lines || []).some((l) => l.when.some((w) => isAt(w, sw)));

    // ARM on no place or on several (the error ARM_COUNT in generatePresetModel()): a half pair must feed nothing
    const justArm = (modes) => !modes.length || modesKey(modes) === String(BOX.ARM);
    if (armDef && !place) {
        const whole = armDef.pair && armDef.pair.every((sw) => modesAt(cells, sw, 1).includes(BOX.ARM));
        if (armDef.pair && !whole) {
            const open = { role: 'ARM', name: armDef.name, channel: armDef.channel, step: null };
            channelDefs = channelDefs.map((c) => (c === armDef ? open : c));
            armDef = open;
        }
        changed = changed.filter((c) => !(justArm(c.old) && justArm(c.now)) || (whole && armDef.pair.includes(c.sw)));
    }
    if (armDef && place) {
        const before = armDef.pair ? armDef.pair : [armDef.direct];
        const now = place.pair || [place.sw];
        if (before.join() !== now.join()) {
            const busy = now.filter((sw) => !before.includes(sw) && channelDefs.some((c) => c !== armDef && usesSwitch(c, sw)));
            if (busy.length) {
                busy.forEach((sw) => misfit('ARM_CHANNEL', `${sw}: another channel of this preset uses it, so ARM cannot take it`, [sw]));
                return { defs: channelDefs, cells, findings, rth: null };
            }
            const moved = { role: 'ARM', name: armDef.name, channel: armDef.channel, ...(place.pair ? { pair: place.pair.slice() } : { [place.stepped ? 'step' : 'direct']: place.sw }) };
            channelDefs = channelDefs.map((c) => (c === armDef ? moved : c));
            armDef = moved;
            changed = changed.filter((c) => !([...before, ...now].includes(c.sw) && justArm(c.old) && justArm(c.now)));
        }
    }
    // A mode on a button of the ARM pair would switch with every press of the pair
    const pair = armDef && armDef.pair ? armDef.pair : null;
    const onPair = changed.filter((c) => pair && pair.includes(c.sw) && !(c.pos === 1 && modesKey(c.now) === String(BOX.ARM)));
    if (onPair.length) {
        onPair.forEach(({ sw, pos }) => misfit('ARM_PAIR', `${label(sw, pos)}: ${pair.join(' + ')} arm and disarm together and carry no other mode`, [label(sw, pos), pair.join(' + ')]));
        return { defs: channelDefs, cells, findings, rth: null };
    }
    // The RTH line (the top one) is that of the core's position while it keeps RTH, else the first position with RTH
    const rthAt = [];
    Object.keys(cells).forEach((sw) => cells[sw].forEach((_, pos) => { if (modesAt(cells, sw, pos).includes(BOX.NAV_RTH)) rthAt.push([sw, pos]); }));
    const rthMoved = changed.some((c) => c.old.includes(BOX.NAV_RTH) !== c.now.includes(BOX.NAV_RTH));
    const coreRth = profile.core.RTH ? [profile.core.RTH.sw, profile.core.RTH.pos] : null;
    const rthPos = coreRth && rthAt.some(([sw, pos]) => sw === coreRth[0] && pos === coreRth[1]) ? null : (rthAt[0] || null);
    if (rthMoved) {
        const modeDef = channelDefs.find((c) => c.role === 'MODE');
        const onModeChannel = (sw) => Boolean(modeDef) && (modeDef.lines || []).some((l) => !l.fallback && l.when.some((w) => isAt(w, sw)));
        const off = rthAt.filter(([sw]) => !onModeChannel(sw));
        if (!rthAt.length) {
            misfit('NO_RTH', 'This preset is built around its RTH level; without RTH continue as Custom model', []);
        } else if (off.length) {
            misfit('RTH_CHANNEL', `${label(off[0][0], off[0][1])}: NAV RTH only goes on a switch of the mode channel CH${FIRST_AUX_CHANNEL + 1}`, [label(off[0][0], off[0][1]), String(FIRST_AUX_CHANNEL + 1)]);
        }
        if (findings.length) return { defs: channelDefs, cells, findings, rth: null };
    }
    const edits = channelDefs.map((c) => (c.levels && c.lines && !c.direct && !c.knob && !c.tuning
        ? {
            ...c, edit: true, baseSet: c.levels[c.base || 0].modes.slice(),
            list: listOf(c),
        }
        : { ...c }));
    const mode = edits.find((c) => c.role === 'MODE' && c.edit);
    const fitsModeChannel = (sw, pos, now) => {
        const other = now.filter((id) => !(id in MODE_RANK));
        if (!other.length) return true;
        misfit('MODE_CHANNEL', `${label(sw, pos)}: ${other.map(modeName).join(', ')} cannot share the mode channel CH${FIRST_AUX_CHANNEL + 1}, where one level is on at a time`,
            [label(sw, pos), other.map(modeName).join(', '), String(FIRST_AUX_CHANNEL + 1)]);
        return false;
    };
    const mentions = (l, sw, pos) => !l.fallback && l.when.some((w) => isAt(w, sw, pos));
    const added = [];

    changed.forEach(({ sw, pos, old, now }) => {
        if (edits.some((c) => c.direct === sw)) return;        // its levels are the positions
        const lined = edits.filter((c) => c.edit && c.list.some((l) => mentions(l, sw, pos)));
        if (lined.length) {
            lined.forEach((c) => {
                c.touched = true;
                if (c === mode) {
                    if (!fitsModeChannel(sw, pos, now)) return;
                    const own = c.list.filter((l) => mentions(l, sw, pos));
                    const launches = (l) => l.set.includes(BOX.NAV_LAUNCH);
                    const lines = now.length ? positionLines([sw, pos], now).map((l) => ({ ...l, origin: (own.find((o) => launches(o) === launches(l)) || own[0]).origin })) : [];
                    c.list = c.list.flatMap((l) => (l === own[0] ? lines : own.includes(l) ? [] : [l]));
                    return;
                }
                c.list = c.list.flatMap((l) => {
                    if (!mentions(l, sw, pos)) return [l];
                    if (!now.length && l.when.length === 1) return [];
                    let when = l.when;
                    if (old.includes(BOX.MULTI_FUNCTION) && !now.includes(BOX.MULTI_FUNCTION)) when = when.filter((w) => w !== ARMED);
                    if (!old.includes(BOX.MULTI_FUNCTION) && now.includes(BOX.MULTI_FUNCTION) && !when.includes(ARMED)) when = [...when, ARMED];
                    const set = uniqueModes(l.set.filter((id) => !old.includes(id)).concat(now));
                    return [{ ...l, when, set }];
                });
            });
            return;
        }
        if (!now.length) return;
        const homes = edits.filter((c) => c.edit && c.list.some((l) => !l.fallback && l.when.some((w) => isAt(w, sw))));
        if (!homes.length) {
            if (!added.includes(sw)) added.push(sw);
            return;
        }
        const priority = now.some((id) => (MODE_RANK[id] || 0) >= MODE_RANK[BOX.NAV_LAUNCH]);
        const home = homes.length === 1 ? homes[0] : (homes.find((c) => (c === mode) === priority) || homes[0]);
        home.touched = true;
        const p = [sw, pos];
        if (home === mode) {
            if (fitsModeChannel(sw, pos, now)) home.list.push(...positionLines(p, now));
            return;
        }
        if (home.baseSet.length) {
            misfit('BASE', `${label(sw, pos)}: ${home.name} has modes while none of its lines is on`, [label(sw, pos), home.name]);
            return;
        }
        // The new line comes first, and after every line it can be on with follows one with the modes of both
        const armed = now.includes(BOX.MULTI_FUNCTION) ? [ARMED] : [];
        const list = [{ when: [p, ...armed], set: now.slice(), rth: false, fallback: false, origin: null }];
        home.list.forEach((l) => {
            list.push(l);
            if (l.fallback || l.when.some((w) => isAt(w, sw)) || l.when.includes(CHOSEN)) return;
            list.push({ when: [...l.when, p, ...armed.filter((a) => !l.when.includes(a))], set: uniqueModes(l.set.concat(now)), rth: false, fallback: false, origin: null });
        });
        home.list = list;
    });

    // A switch the preset does not use carries only the pilot's changes: the stage's proposals on its other positions
    // (e.g. OSD ALT 1, which the preset has on the knob S1) would give such a mode a second range on another channel
    const unused = {};
    added.forEach((sw) => cells[sw].forEach((_, pos) => {
        if (modesAt(base, sw, pos).length && !changed.some((c) => c.sw === sw && c.pos === pos)) {
            unused[sw] = { ...(unused[sw] || {}), [pos]: null };
        }
    }));
    if (Object.keys(unused).length) {
        const free = { ...changes };
        Object.keys(unused).forEach((sw) => { free[sw] = { ...(changes[sw] || {}), ...unused[sw] }; });
        cells = cellsOf(free);
    }

    // ARM on a multi-position switch goes through the ARM channel, its position is free on the switch's own channel
    const ownModes = (sw, pos) => modesAt(cells, sw, pos).filter((id) => !(id === BOX.ARM && place && place.stepped));
    template.inventory.filter((e) => added.includes(e.name)).forEach((element) => {
        const sw = element.name;
        const tunes = element.positions.some((_, pos) => ownModes(sw, pos).some((id) => TUNE_MODES.includes(id)));
        if (element.positions.length <= 3 && !(tunes && holdsOf().length)) {
            edits.push({ role: 'SWITCH', name: sw, direct: sw });
            return;
        }
        edits.push({
            role: 'SWITCH', name: sw, edit: true, touched: true, levels: [], baseSet: ownModes(sw, 0),
            list: element.positions.slice(1).map((_, k) => ({ when: [[sw, k + 1]], set: ownModes(sw, k + 1), rth: false, fallback: false, origin: null })),
        });
    });

    // Navigation modes on another channel: their positions put the mode channel on its ANGLE level
    const angle = mode ? mode.levels.findIndex((l) => modesKey(l.modes) === String(BOX.ANGLE)) : -1;
    if (angle >= 0) {
        changed.forEach(({ sw, pos }) => {
            const needs = !mode.list.some((l) => mentions(l, sw, pos)) && modesAt(cells, sw, pos).some(isNavigation);
            const has = mode.list.some((l) => l.fallback && l.when.length === 1 && isAt(l.when[0], sw, pos));
            if (needs && !has) mode.list.push({ when: [[sw, pos]], set: [BOX.ANGLE], rth: false, fallback: true, origin: angle });
            if (!needs && has) mode.list = mode.list.filter((l) => !(l.fallback && l.when.length === 1 && isAt(l.when[0], sw, pos)));
            if (needs !== has) mode.touched = true;
        });
    }
    if (mode && mode.touched) {
        const top = rthPos || coreRth;
        mode.list = mode.list.map((l) => ({ ...l, rth: Boolean(top) && l.set.includes(BOX.NAV_RTH) && l.when.length === 1 && isAt(l.when[0], top[0], top[1]) }));
        mode.list = mode.list.map((l, i) => ({ l, i })).sort((a, b) => modeLineRank(a.l) - modeLineRank(b.l) || a.i - b.i).map((e) => e.l);
    }

    const defs = edits.map((c) => {
        if (!c.edit || !c.touched) {
            const { edit, touched, baseSet, list, ...plain } = c;
            return asDefined(plain);
        }
        const { edit, touched, baseSet, list, ...plain } = rebuildLevels({ ...c, list: tuningOff(c.list, c.baseSet, holdsOf()) });
        if (plain.levels.length === 1 && plain.levels[0].modes.length === 0) return { ...plain, empty: true };
        return plain;
    });
    return { defs, cells, findings, rth: rthPos, place };
}

// An airplane with FEATURE_FW_LAUNCH has no NAV LAUNCH box, one with FEATURE_FW_AUTOTRIM no SERVO AUTOTRIM box
// (inav fc_msp_box.c:286-293, maintenance-10.x)
const FEATURE_MODES = Object.freeze([BOX.NAV_LAUNCH, BOX.SERVO_AUTOTRIM]);

// knownIds: the permanent box ids the FC offers (FC.AUX_CONFIG_IDS), null or empty = not known, nothing left out
export function modesNotOffered(knownIds) {
    return knownIds && knownIds.length ? FEATURE_MODES.filter((id) => !knownIds.includes(id)) : [];
}

// knownIds first, then the boxes an FC offers with every other choice of the two features: a model on the card may have
// been written for any of them
export function offeredVariants(knownIds) {
    const now = modesNotOffered(knownIds).join();
    return [knownIds, ...[[], ...FEATURE_MODES.map((id) => [id]), FEATURE_MODES].filter((ids) => ids.join() !== now)
        .map((ids) => MODES.map((m) => m.id).filter((id) => !ids.includes(id)))];
}

export function cellWithout(value, ids) {
    const modes = cellModes(value);
    const kept = modes.filter((id) => !ids.includes(id));
    if (kept.length === modes.length) return value;
    return kept.length > 1 ? kept : (kept.length ? kept[0] : null);
}

// The levels stay where they are, also one no line uses any more: every other position keeps its channel value and range,
// so a radio written before the feature was changed on the FC still fits
function withoutModes({ defs, cells }, ids) {
    const freed = (w) => {
        const cell = Array.isArray(w) && cells[w[0]] ? cells[w[0]][w[1]] : null;
        return Boolean(cell) && cell.value !== null && cellWithout(cell.value, ids) === null;
    };
    const left = Object.fromEntries(Object.entries(cells).map(([sw, list]) => [sw, list.map((cell) => {
        const value = cell && cellWithout(cell.value, ids);
        return cell && value !== null ? { ...cell, value } : null;
    })]));
    return {
        cells: left,
        defs: defs.map((c) => {
            if (!c.levels || !c.levels.some((l) => l.modes.some((id) => ids.includes(id)))) return c;
            let lines = (c.lines || []).filter((l) => !l.when.some(freed));
            if (ids.includes(BOX.NAV_LAUNCH)) {
                // no launch to wait for: the position is its navigation mode at once
                lines = lines.filter((l) => !l.when.includes(BEFORE)).map((l) => (l.when.includes(LEFT) ? { ...l, when: l.when.filter((w) => w !== LEFT) } : l));
            }
            if (c.role === 'MODE') {
                // e.g. LAUNCH with HORIZON is only HORIZON without LAUNCH, and belongs below POSHOLD
                const rank = (l) => modeLineRank({ rth: l.rth, set: c.levels[l.level].modes.filter((id) => !ids.includes(id)) });
                lines = lines.map((l, i) => ({ l, i })).sort((a, b) => rank(a.l) - rank(b.l) || a.i - b.i).map((e) => e.l);
            }
            return {
                ...c, lines,
                levels: c.levels.map((l, i) => {
                    const modes = l.modes.filter((id) => !ids.includes(id));
                    return modes.length === l.modes.length ? l : lv(modes, i === c.base || lines.some((n) => n.level === i) ? undefined : null);
                }),
            };
        }),
    };
}

// reservedChannels: see reserved.js; voice: id of a voice (voices.js) or false; knobs, knobArm: knobs.js
// planKnobs().mixes, knobArms(); arming: armingOf(); definitions: replaced only by tests.
// With an error finding yaml is null and modeRanges is empty: nothing may be written. modeRanges have the shape of
// buildModeRanges().ranges, tuning is for adjustments.js. For an Ethos radio there is no file here, ethosModel.js makes
// it from channels.
export function generatePresetModel({
    template, preset, reservedChannels = [], modelName = DEFAULT_MODEL_NAME, voice = false, rcmap = DEFAULT_RCMAP,
    existingFiles = [], knobs = [], definitions = PRESET_DEFS, board: radioBoard = null, arming = null, changes = {}, knownIds = null, knobArm = [],
} = {}) {
    const findings = [];
    const fail = (channels = []) => ({ yaml: null, path: null, name: null, modeRanges: [], channels, tuning: null, chain: null, findings });

    let board = template && template.edgetxBoard;
    if (template && EDGETX_BOARDS[board]) {
        try {
            board = modelBoard(template, radioBoard);
        } catch (e) {
            findings.push(error('UNKNOWN_BOARD', e.message));
            return fail();
        }
    }
    const boardDef = EDGETX_BOARDS[board];
    if (!template || !boardDef) {
        findings.push(error('UNKNOWN_BOARD', `No EdgeTX model schema for board "${board}"`));
        return fail();
    }
    const defs = definitions[template.id];
    const profile = presetProfile(template.id);
    if (!defs || !profile) {
        findings.push(error('NO_PRESET_SUPPORT', `Transmitter "${template.id}" has no preset models`));
        return fail();
    }
    const presetDefs = defs[preset];
    if (!presetDefs || !PRESET_STAGE[preset]) {
        findings.push(error('UNKNOWN_PRESET', `Preset "${preset}" does not exist for ${template.id}`));
        return fail();
    }
    let sticks;
    try {
        sticks = parseRcmap(rcmap);
    } catch (e) {
        findings.push(error('BAD_RCMAP', e.message));
        return fail();
    }
    const stage = PRESET_STAGE[preset];
    const edited = applyPresetChanges({ template, profile, stage, channelDefs: presetDefs, changes: changes || {}, knobArm });
    findings.push(...edited.findings);
    if (findings.some((f) => f.level === 'error')) return fail();
    const missing = modesNotOffered(knownIds);
    const { defs: channelDefs, cells } = missing.length ? withoutModes(edited, missing) : edited;
    const rthCore = profile.core.RTH;

    const blocked = blockedChannels(reservedChannels);
    channelDefs.filter((c) => c.channel && blocked.includes(c.channel)).forEach((c) => {
        findings.push(coreReservedFinding(reservedChannels, c.channel, c.name));
    });
    let next = FIRST_FREE_CHANNEL;
    const placed = channelDefs.map((c) => {
        if (c.channel) return { ...c };
        while (blocked.includes(next)) next++;
        const channel = next <= RC_CHANNEL_COUNT ? next : null;
        next++;
        if (channel === null) {
            findings.push(error('NO_FREE_CHANNEL', `No free channel for ${c.name}: CH${FIRST_FREE_CHANNEL}-CH${RC_CHANNEL_COUNT} are reserved or taken`));
        }
        return { ...c, channel };
    });
    if (findings.some((f) => f.level === 'error')) return fail();

    let rthCondition;
    try {
        const rthAt = edited.rth || [rthCore.sw, rthCore.pos];
        rthCondition = edgetxSwitchPosition(template, rthAt[0], rthAt[1]);
    } catch (e) {
        findings.push(error('UNKNOWN_SWITCH', e.message));
        return fail();
    }
    const channels = [];
    const conditionOf = (when) => (typeof when === 'string' ? when : edgetxSwitchPosition(template, when[0], when[1]));
    // LEFT and BEFORE are about the first condition of their line: "@left" -> "@leftSC0"
    const conditionsOf = (l) => l.when.map((when) => (when === LEFT || when === BEFORE ? `${when}${conditionOf(l.when[0])}` : conditionOf(when)));
    for (const c of placed) {
        if (c.empty) continue;
        let levels;
        let source = null;
        let lines = [];
        let knob = null;
        try {
            if (c.pair) {
                // The exception to "ARM never on a button" holds only for two different, verified push buttons
                const members = c.pair.map((sw) => findElement(template, sw));
                if (c.role !== 'ARM' || members.length !== 2 || c.pair[0] === c.pair[1] || members.some((e) => !e || e.type !== 'momentary')) {
                    findings.push(error('ARM_PAIR', `${c.name}: ARM on a pair needs two different push buttons, ${c.pair.join(' + ')} are not`));
                    continue;
                }
                c.pair.forEach((sw) => edgetxSwitchPosition(template, sw, 1));   // throws for unverified elements
            }
            if (c.pair || c.step !== undefined) {
                levels = [lv([]), lv([BOX.ARM])];
                lines = [{ when: [ARMED], level: 1, rth: false, conditions: [ARMED] }];
            } else if (c.direct) {
                const element = findElement(template, c.direct);
                if (!element || !cells[c.direct]) throw new Error(`${c.direct} is no switch on ${template.id}`);
                edgetxSwitchPosition(template, c.direct, 0);   // throws for unverified / unsupported elements
                source = c.direct;
                levels = cells[c.direct].map((cell) => lv(cell ? cellModes(cell.value) : []));
            } else if (c.knob) {
                if (!presetKnobs(template).includes(c.knob)) continue;
                knob = KNOB_SOURCES[template.edgetxBoard][c.knob];
                levels = c.levels;
            } else if (c.tuning === 'select') {
                levels = Array.from({ length: MAX_LEVELS }, () => lv([]));
                lines = levels.slice(1).map((_, i) => ({ when: [`@sel${i + 1}`], level: i + 1, rth: false, conditions: [`@sel${i + 1}`] }));
            } else if (c.tuning === 'value') {
                levels = [lv([]), lv([]), lv([])];
                lines = [[TRIM_SWITCHES.valueDown, 0], [TRIM_SWITCHES.valueUp, 2]]
                    .map(([trim, level]) => ({ when: ['@tuning', trim], level, rth: false, conditions: ['@tuning', trim] }));
            } else {
                levels = c.levels;
                lines = c.lines.map((l) => ({ ...l, conditions: conditionsOf(l) }));
            }
        } catch (e) {
            findings.push(error('UNKNOWN_SWITCH', `${c.name}: ${e.message}`));
            continue;
        }
        const n = levels.length;
        const seven = n === MODE_MAX_LEVELS && c.role === 'MODE' && c.channel === FIRST_AUX_CHANNEL + 1;
        const weights = c.weights || (seven ? MODE_LEVELS_7.weights : LEVEL_WEIGHTS[n]);
        const edges = c.edges || (seven ? MODE_LEVELS_7.edges : LEVEL_EDGES[n]);
        const minMargin = seven ? MODE_MIN_MARGIN_US : MIN_MARGIN_US;
        if (!weights || !edges || weights.length !== n || n > (seven ? MODE_MAX_LEVELS : MAX_LEVELS)) {
            findings.push(error('TOO_MANY_LEVELS', c.role === 'MODE'
                ? `${c.name} has ${n} levels; ${MODE_MAX_LEVELS} at most fit the mode channel CH${FIRST_AUX_CHANNEL + 1}`
                : `${c.name} has ${n} levels; ${MAX_LEVELS} at most fit one channel (ELRS Hybrid)`));
            continue;
        }
        lines.forEach((l) => {
            if (l.conditions.length > MAX_CONDITIONS) findings.push(error('BAD_LINE', `${c.name}: a line may combine ${MAX_CONDITIONS} conditions at most`));
        });
        // Adj P: every level is another parameter (the FC's adjustment ranges), so each needs its margin
        checkLevelMargins(c.channel, weights, edges, c.tuning === 'select' ? null : levels.map((l) => l.modes), minMargin).forEach((p) => {
            findings.push(error('MARGIN', p.margin === null
                ? `${c.name} (CH${c.channel}) level ${p.level}: ${p.us} us in ELRS ${p.mode} lands in the range of other modes`
                : `${c.name} (CH${c.channel}) level ${p.level}: ${p.us} us in ELRS ${p.mode} is ${p.margin} us from its range edge (${minMargin} us needed)`));
        });
        channels.push({ ...c, source, knob, levels, lines, weights, edges, base: c.tuning === 'value' ? 1 : (c.base || 0) });
    }

    // A channel that could not be built fails the model; the guards below would only report its absence
    if (findings.some((f) => f.level === 'error')) return fail();

    // Safety guards, on the preset as defined and with the pilot's changes
    const byChannel = new Map(channels.map((c) => [c.channel, c]));
    const arm = byChannel.get(FIRST_AUX_CHANNEL);
    const armSwitch = arm && arm.source ? findElement(template, arm.source) : null;
    if (!edited.place) {
        findings.push(error('ARM_COUNT', armCountText(template, cells, knobArm)));
    } else if (!arm || !arm.levels.some((l) => l.modes.includes(BOX.ARM)) || arm.levels.some((l) => l.modes.some((m) => m !== BOX.ARM))
        || (!arm.pair && !arm.step && !(armSwitch && ['2pos', '3pos'].includes(armSwitch.type)))
        || (arm.step && (cells[arm.step] || []).some((cell) => cell && cellModes(cell.value).includes(BOX.ARM) && cellModes(cell.value).length > 1))
        || channels.some((c) => c !== arm && c.levels.some((l) => l.modes.includes(BOX.ARM)))) {
        findings.push(error('CORE_ARM', `ARM must sit alone on CH${FIRST_AUX_CHANNEL}, on an element that holds its position or a pair of push buttons`));
    }
    if (arm && arm.step) findings.push(...armTuneFindings(arm.step, switchModes(cells, arm.step)));
    const modeChannel = byChannel.get(FIRST_AUX_CHANNEL + 1);
    const levelsWith = (c, id) => c.levels.filter((l) => l.modes.includes(id));
    if (!modeChannel || modeChannel.role !== 'MODE' || !levelsWith(modeChannel, BOX.NAV_RTH).length
        || channels.some((c) => c !== modeChannel && levelsWith(c, BOX.NAV_RTH).length)
        || levelsWith(modeChannel, BOX.NAV_RTH).some((l) => !l.modes.includes(BOX.ANGLE) || l.modes.includes(BOX.MANUAL))) {
        findings.push(error('CORE_RTH', `NAV RTH must sit on the mode channel CH${FIRST_AUX_CHANNEL + 1} only, with ANGLE and without MANUAL`));
    }
    const lineIndex = (c, id) => c.lines.map((l, i) => (c.levels[l.level].modes.includes(id) ? i : -1)).filter((i) => i >= 0);
    // On another channel than CH6, LAUNCH or MANUAL would be on together with the other levels of CH6
    const launchSomewhere = channels.some((c) => levelsWith(c, BOX.NAV_LAUNCH).length);
    if ((launchSomewhere && channels.some((c) => c !== modeChannel && levelsWith(c, BOX.MANUAL).length))
        || channels.some((c) => levelsWith(c, BOX.NAV_LAUNCH).length && (c !== modeChannel
        || levelsWith(c, BOX.NAV_LAUNCH).some((l) => l.modes.includes(BOX.NAV_RTH) || l.modes.includes(BOX.MANUAL))
        || Math.max(-1, ...lineIndex(c, BOX.NAV_LAUNCH)) > Math.min(Infinity, ...lineIndex(c, BOX.MANUAL))))) {
        findings.push(error('LAUNCH_EXCLUSIVE', `NAV LAUNCH must sit on the mode channel CH${FIRST_AUX_CHANNEL + 1} only, below MANUAL and never with NAV RTH or MANUAL; MANUAL then only there`));
    }
    channels.forEach((c) => {
        if (c.lines.length === 0) return;
        const rthLines = c.lines.filter((l) => l.conditions.includes(rthCondition));
        const last = c.lines[c.lines.length - 1];
        const carriesRth = c.levels.some((l) => l.modes.includes(BOX.NAV_RTH));
        if ((c.role === 'MODE' || carriesRth) && (!last.rth || last.conditions.length !== 1 || last.conditions[0] !== rthCondition)) {
            findings.push(error('RTH_PRIORITY', `${c.name}: the RTH position ${rthCondition} must be the last (highest priority) line`));
        } else if (rthLines.some((l) => l !== last)) {
            findings.push(error('RTH_PRIORITY', `${c.name}: ${rthCondition} is used below the top line`));
        }
    });

    const modeRanges = [];
    channels.forEach((c) => {
        modeRuns(c.levels.map((l) => l.modes)).forEach(({ id, from, to }) => modeRanges.push({
            id, auxChannelIndex: c.channel - FIRST_AUX_CHANNEL, range: { start: c.edges[from], end: c.edges[to + 1] },
            channel: c.channel, sw: c.name, role: c.role,
        }));
        if (c.channel > ELRS_SWITCH_LAST_CHANNEL) {
            findings.push({ level: 'warn', code: 'ELRS_FULL_RES_16', text: `${c.name} sits on CH${c.channel}: ExpressLRS sends CH13-CH16 only in Full Res 16ch` });
        }
    });
    modeRanges.sort((a, b) => a.channel - b.channel || a.range.start - b.range.start || a.id - b.id);
    findings.push(...validateRanges(modeRanges));
    if (modeRanges.length > MAX_MODE_ACTIVATION_CONDITION_COUNT) {
        findings.push(error('TOO_MANY_RANGES', `${modeRanges.length} mode ranges, the FC holds ${MAX_MODE_ACTIVATION_CONDITION_COUNT}`));
    }

    const summary = () => channels.slice().sort((a, b) => a.channel - b.channel).map((c) => ({
        channel: c.channel,
        role: c.role,
        name: c.name,
        source: c.source,
        ...(template.ethos ? { base: c.base } : {}),
        ...(c.pair ? { pair: c.pair.slice() } : {}),
        ...(c.step ? { step: c.step } : {}),
        levels: c.levels.map((l, i) => ({
            modes: l.modes.slice(),
            weight: c.weights[i],
            range: { start: c.edges[i], end: c.edges[i + 1] },
            micros: Object.fromEntries(ELRS_MODES.map((mode) => [mode, levelMicros(c.weights[i], c.channel, mode)])),
            say: sayOf(l),
        })),
        lines: c.lines.map((l) => ({ when: l.conditions.slice(), level: l.level })),
    }));
    const incomplete = () => fail(summary());
    // Without one place for ARM there is no arm lock to build the rest on
    if (!edited.place) return incomplete();
    const noFile = () => {
        // ARM is not announced on purpose: the radio cannot know whether INAV accepted the arming
        const said = new Set();
        const silent = new Set();
        channels.filter((c) => c.role !== 'ARM').forEach((c) => c.levels.forEach((l) => {
            if (sayOf(l)) said.add(sayOf(l));
            l.modes.forEach((m) => silent.add(m));
        }));
        [...silent].forEach((m) => { if (said.has(SOUND_FILES[m])) silent.delete(m); });
        if (silent.size) {
            findings.push({ level: 'info', code: 'VOICE_NO_FILE', text: `No announcement for ${[...silent].map(modeName).join(', ')}: the voices have no file for it` });
        }
    };
    if (template.ethos) {
        if (voice) noFile();
        const channelOf = (role) => (channels.find((c) => c.role === role) || {}).channel || null;
        const [selectChannel, valueChannel] = [channelOf('ADJP'), channelOf('ADJV')];
        return { ...incomplete(), modeRanges, tuning: selectChannel && valueChannel ? { selectChannel, valueChannel } : null };
    }

    const mixes = [];
    const limits = [];
    const logical = [];
    const functions = [];
    const pairs = new Map();
    const andSwitch = (a, b) => {
        if (!pairs.has(`${a},${b}`)) {
            logical.push([['func', 'FUNC_AND'], ['def', `"${a},${b}"`]]);
            pairs.set(`${a},${b}`, `L${logical.length}`);
        }
        return pairs.get(`${a},${b}`);
    };
    // '@armed' etc. are replaced by "L<n>" once all logical switches exist (resolve() below), so a line can name one that
    // is made later
    const tokens = new Map();
    const addLogical = (entry) => `L${logical.push(entry)}`;
    sticks.forEach((letter, k) => {
        const src = EDGETX_STICK_SOURCES[letter];
        mixes.push([['destCh', k], ['srcRaw', `"${src}"`], ['weight', 100]]);
        limits.push([k, src]);
    });
    channels.slice().sort((a, b) => a.channel - b.channel).forEach((c) => {
        const destCh = c.channel - 1;
        if (c.knob) {
            const thresholds = stepThresholds(c.levels.length);
            c.lines = thresholds.map((t, k) => {
                const on = addLogical([['func', 'FUNC_VPOS'], ['def', `"${c.knob},${t}"`]]);
                return { when: [on], level: k + 1, rth: false, conditions: [on] };
            });
            tokens.set('top', c.lines[c.lines.length - 1].conditions[0]);
        } else if (c.tuning === 'select') {
            // level k while the parameter variable is above k - 1; above 0 a parameter is chosen
            c.lines.forEach((l, k) => tokens.set(`sel${k + 1}`, addLogical([['func', 'FUNC_VPOS'], ['def', `"gv(${TUNING_GVAR}),${k}"`]])));
            tokens.set('chosen', tokens.get('sel1'));
        }
        if (c.source) {
            mixes.push([['destCh', destCh], ['srcRaw', `"${c.source}"`], ['weight', 100]]);
        } else {
            mixes.push([['destCh', destCh], ['srcRaw', '"MAX"'], ['weight', c.weights[c.base]]]);
        }
        c.lines.forEach((l) => {
            const swtch = l.conditions.slice(1).reduce((a, b) => andSwitch(a, b), l.conditions[0]);
            mixes.push([['destCh', destCh], ['srcRaw', '"MAX"'], ['mltpx', 'REPL'], ['weight', c.weights[l.level]], ['swtch', `"${swtch}"`]]);
        });
        limits.push([destCh, c.name]);
    });
    // Mix lines stay in channel order, the lines of a channel together
    knobs.forEach((knob) => {
        const place = (list, channelOf) => { const i = list.findIndex((e) => channelOf(e) >= knob.channel); return i < 0 ? list.length : i; };
        mixes.splice(place(mixes, (m) => m[0][1] + 1), 0, ...knobMixes(knob, (entry) => `L${logical.push(entry)}`));
        limits.splice(place(limits, (l) => l[0] + 1), 0, [knob.channel - 1, knob.name]);
    });

    // `<channel>,<start>,<end>` -> logical switch of an announcement, reused by basics(): EdgeTX holds only 64
    const windows = new Map();
    if (voice) {
        channels.filter((c) => c.role !== 'ARM').forEach((c) => {
            const says = c.levels.map(sayOf);
            const runs = [];        // neighbouring levels with the same announcement: levels p..q
            says.forEach((say, i) => {
                const last = runs[runs.length - 1];
                if (last && last.q === i - 1 && last.say === say) last.q = i;
                else if (say) runs.push({ p: i, q: i, say });
            });
            const src = `ch(${c.channel - 1})`;
            const top = says.length - 1;
            const ls = (func, value, andsw) => addLogical([['func', func], ['def', `"${src},${value}"`], ...(andsw ? [['andsw', `"${andsw}"`]] : [])]);
            const triggerOf = ({ p, q }) => {
                if (p === 0 && q === top) return null;
                if (c.knob) {
                    const on = p > 0 ? c.lines[p - 1].conditions[0] : null;
                    const off = q < top ? c.lines[q].conditions[0] : null;
                    return on && off ? andSwitch(on, `!${off}`) : on || `!${off}`;
                }
                const lo = p > 0 ? threshold(c.weights, p - 1) : null;
                const hi = q < top ? threshold(c.weights, q) : null;
                if (lo === null) return ls('FUNC_VNEG', hi);
                if (hi === null) return ls('FUNC_VPOS', lo);
                // the switch of a neighbouring run at the end of the channel serves as the other border
                const below = runs.find((r) => r.p === 0 && r.q === p - 1);
                const above = runs.find((r) => r.q === top && r.p === q + 1);
                return below ? ls('FUNC_VNEG', hi, `!${below.trigger}`) : ls('FUNC_VPOS', lo, above ? `!${above.trigger}` : ls('FUNC_VNEG', hi));
            };
            const atEnd = (r) => r.p === 0 || r.q === top;
            [...runs.filter(atEnd), ...runs.filter((r) => !atEnd(r))].forEach((r) => {
                r.trigger = triggerOf(r);
                if (r.trigger && !c.knob) windows.set([c.channel, c.edges[r.p], c.edges[r.q + 1]].join(), r.trigger);
            });
            runs.filter((r) => r.trigger).forEach((r) => {
                functions.push([['swtch', `"${r.trigger}"`], ['func', 'PLAY_TRACK'], ['def', `"${voice}${r.say},1,!1x"`]]);
            });
        });
        noFile();
    }

    const select = channels.find((c) => c.tuning === 'select');
    const value = channels.find((c) => c.tuning === 'value');
    const tuning = select && value && tokens.has('top') ? { selectChannel: select.channel, valueChannel: value.channel } : null;
    if ((select || value) && !tuning) findings.push(error('TUNING', 'The in-flight tuning needs Adj P, Adj V and the OSD knob'));
    const armPair = channels.find((c) => c.role === 'ARM' && c.pair) || null;
    const extra = basics({
        template, board: boardDef, cells, logical, throttle: EDGETX_STICK_SOURCES.T,
        ranges: modeRanges.concat(knobs.flatMap((k) => k.ranges || [])),
        position: (sw, pos) => edgetxSwitchPosition(template, sw, pos),
        tuning: tuning ? tokens.get('top') : null,
        pair: armPair ? armPair.pair.map((sw) => edgetxSwitchPosition(template, sw, 1)) : null,
        step: armStep(template, edited.place), windows,
    });
    findings.push(...extra.findings);
    if (extra.arm) {
        if (extra.arm.mix) {
            const at = mixes.map((m) => m[0][1]).lastIndexOf(extra.arm.channel - 1);
            mixes.splice(at + 1, 0, ...extra.arm.mix);
        }
        tokens.set('armed', extra.armed);
        // LEFT reads itself as its memory; numbered after "in flight", it sees that result of the same pass
        const lefts = new Set(channels.flatMap((c) => c.lines.flatMap((l) => l.conditions)).filter((w) => w.startsWith(LEFT)));
        const inFlight = lefts.size ? extra.inFlight() : null;
        lefts.forEach((w) => {
            const left = `L${logical.length + 1}`;
            tokens.set(w.slice(1), addLogical([['func', 'FUNC_OR'], ['def', `"!${w.slice(LEFT.length)},${left}"`], ['andsw', `"${inFlight}"`]]));
        });
    }
    if (extra.tuning) tokens.set('tuning', extra.tuning);

    const chain = extra.lock ? buttonChain({
        template, button: PRESET_BUTTONS[template.id], lock: extra.lock, armed: extra.armed, sticks, arming, logical, functions, findings,
    }) : null;
    let gvars = [];
    if (tuning) {
        // The throttle trim counts the parameter variable while tuning, outside it is held at "none". IncDec steps once
        // per press and stays inside min / max (EdgeTX functions.cpp:291-301).
        [[TRIM_SWITCHES.selectUp, 1], [TRIM_SWITCHES.selectDown, -1]].forEach(([trim, step]) => {
            functions.push([['swtch', `"${andSwitch('@tuning', trim)}"`], ['func', 'ADJUST_GVAR'], ['def', `"${TUNING_GVAR},IncDec,${step},1"`]]);
        });
        functions.push([['swtch', '"!@tuning"'], ['func', 'ADJUST_GVAR'], ['def', `"${TUNING_GVAR},Cst,0,1"`]]);
        // min / max are stored as offsets from -1024 / +1024 (EdgeTX myeeprom.h:67-70)
        gvars = [[TUNING_GVAR, [['name', '"Par"'], ['min', 1024], ['max', 1024 - (MAX_LEVELS - 1)], ['popup', 1]]]];
    }

    const resolve = (raw) => String(raw).replace(/@(\w+)/g, (_, name) => {
        if (!tokens.has(name)) {
            findings.push(error('BAD_LINE', `"${name}" does not exist in this model`));
            return 'NONE';
        }
        return tokens.get(name);
    });
    [mixes, logical, functions].forEach((list) => list.forEach((entry) => entry.forEach((kv) => { if (typeof kv[1] === 'string') kv[1] = resolve(kv[1]); })));
    channels.forEach((c) => c.lines.forEach((l) => { l.conditions = l.conditions.map(resolve); }));

    if (mixes.length > MAX_MIXES) findings.push(error('TOO_MANY_MIXES', `${mixes.length} mix lines, EdgeTX holds ${MAX_MIXES}`));
    if (logical.length > MAX_LOGICAL_SWITCHES) findings.push(error('TOO_MANY_LOGICAL_SWITCHES', `${logical.length} logical switches, EdgeTX holds ${MAX_LOGICAL_SWITCHES}`));
    if (functions.length > MAX_CUSTOM_FUNCTIONS) findings.push(error('TOO_MANY_FUNCTIONS', `${functions.length} special functions, EdgeTX holds ${MAX_CUSTOM_FUNCTIONS}`));

    const name = cleanName(modelName, boardDef.modelNameMax, 'Model name', findings);
    const limitEntries = limits.map(([idx, text]) => [idx, [['name', `"${cleanName(text, boardDef.channelNameMax, `CH${idx + 1} name`, findings)}"`]]]);
    const blocks = {
        header: [['name']],
        mixData: mixes.map((m) => m.map(([k]) => k)),
        limitData: limitEntries.map(([, kv]) => kv.map(([k]) => k)),
    };
    if (logical.length) blocks.logicalSw = logical.map((m) => m.map(([k]) => k));
    if (functions.length) blocks.customFn = functions.map((m) => m.map(([k]) => k));
    Object.assign(blocks, basicsSchemaBlocks(extra));
    if (gvars.length) blocks.gvars = gvars.map(([, kv]) => kv.map(([k]) => k));
    if (boardDef.customSwitches) {
        blocks.customSwitches = [];
        blocks.cfsGroupOn = [];
    }
    findings.push(...checkSchemaKeys(board, blocks));

    const path = modelTarget(board, existingFiles, findings);
    if (findings.some((f) => f.level === 'error')) return incomplete();
    const yaml = modelText({ name, board: boardDef, extra, mixes, limits: limitEntries, logical, functions, gvars });
    return { yaml, path, name, modeRanges, channels: summary(), tuning, chain, findings };
}

// Button chain: how long the button was held decides what its release does: reset the flight timer, then the commands of
// CHAIN_COMMANDS, above the last border nothing. Borders in ticks of 0.1 s.
export const CHAIN_TICKS = Object.freeze([15, 30, 45, 60]);
// INAV stick commands (cms.c:1069-1071, rc_controls.c:339-341, 277), sticks in %. ticks: how long the sticks are
// overridden; INAV takes a command after 400 ms (rc_controls.c:190-376).
export const CHAIN_COMMANDS = Object.freeze([
    Object.freeze({ key: 'osdMenu', sticks: Object.freeze({ A: 0, E: 100, T: 0, R: -100 }), ticks: 5, tone: 'Bp1' }),
    Object.freeze({ key: 'save', sticks: Object.freeze({ A: 100, E: -100, T: -100, R: -100 }), ticks: 10, tone: 'Bp2' }),
    Object.freeze({ key: 'loadMission', sticks: Object.freeze({ A: 100, E: 100, T: -100, R: 0 }), ticks: 10, tone: 'Bp3' }),
]);
const CHAIN_END_TONE = 'Wrn1';
const TRIM_SWITCHES = Object.freeze({ selectUp: 'TrimThrUp', selectDown: 'TrimThrDown', valueUp: 'TrimRudRight', valueDown: 'TrimRudLeft' });
// Global variable of the parameter choice, 0-based (GV1)
const TUNING_GVAR = 0;

// When INAV arms from the throttle alone (rc_controls.c:217-222), or that is not known, no stick may be overridden
export function chainCommandsAllowed(arming) {
    if (!arming) {
        return { allowed: false, finding: { level: 'warn', code: 'CHAIN_ARMING_UNREAD', text: 'Platform, motor stop and fixed-wing auto arm of the flight controller are not read: the button chain gets no stick commands', i18n: { key: 'auxiliaryRadioWizardChain_ARMING_UNREAD' } } };
    }
    if (arming.airplane && arming.motorStop && arming.autoArm) {
        return { allowed: false, finding: { level: 'warn', code: 'CHAIN_AUTO_ARM', text: 'fixed_wing_auto_arm is on: INAV arms as soon as the throttle leaves the bottom, so the arm lock of the radio has no effect, and the button chain gets no stick commands', i18n: { key: 'auxiliaryRadioWizardChain_AUTO_ARM' } } };
    }
    return { allowed: true, finding: null };
}

// From the FC settings platform_type, motorstop_on_low and fixed_wing_auto_arm; null = not read. The first two belong to
// a mixer profile and only the active one is read, while the pilot can switch to the other: with fixed_wing_auto_arm on,
// both count as on.
export function armingOf({ platform, motorStop, autoArm }) {
    if (platform == null || motorStop == null || autoArm == null) return null;
    const auto = Number(autoArm) !== 0;
    return { airplane: auto || platform === 'AIRPLANE', motorStop: auto || Number(motorStop) !== 0, autoArm: auto };
}

function buttonChain({ template, button, lock, armed, sticks, arming, logical, functions, findings }) {
    if (!button || !findElement(template, button)) return null;
    const press = edgetxSwitchPosition(template, button, 1);
    const ls = (func, def, andsw = null, duration = 0) => `L${logical.push([['func', func], ['def', `"${def}"`],
        ...(andsw ? [['andsw', `"${andsw}"`]] : []), ...(duration ? [['duration', duration]] : [])])}`;
    const fn = (swtch, func, def) => functions.push([['swtch', `"${swtch}"`], ['func', func], ['def', `"${def}"`]]);
    // Only while the radio does not send ARM, the ARM switch is off, the throttle stick is down and no re-arm window is
    // open. ovr = act AND safe ends in the pass in which one of these goes away; the duration of act alone would outlast
    // its AND switch (EdgeTX switches.cpp:624-659).
    const offDown = ls('FUNC_AND', `!${lock.on},${lock.thrLow}`, `!${armed}`);
    const safe = ls('FUNC_AND', `${offDown},!${lock.fell}`);
    fn(ls('FUNC_EDGE', `${press},0,${CHAIN_TICKS[0]}`, safe), 'RESET', 'Tmr1,1');
    const { allowed, finding } = chainCommandsAllowed(arming);
    if (finding) findings.push(finding);
    if (allowed) {
        CHAIN_COMMANDS.forEach((command, k) => {
            fn(ls('FUNC_EDGE', `${press},${CHAIN_TICKS[k]},<`, safe), 'PLAY_SOUND', `${command.tone},1,1x`);
            const act = ls('FUNC_EDGE', `${press},${CHAIN_TICKS[k]},${CHAIN_TICKS[k + 1]}`, safe, command.ticks);
            const ovr = ls('FUNC_AND', `${act},${safe}`);
            sticks.forEach((letter, ch) => fn(ovr, 'OVERRIDE_CHANNEL', `${ch},${command.sticks[letter]},1`));
        });
        fn(ls('FUNC_EDGE', `${press},${CHAIN_TICKS[CHAIN_TICKS.length - 1]},<`, safe), 'PLAY_SOUND', `${CHAIN_END_TONE},1,1x`);
    }
    return { button, commands: allowed };
}
