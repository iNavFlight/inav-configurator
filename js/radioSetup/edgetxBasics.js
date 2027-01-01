'use strict';

// What every EdgeTX model of the wizard carries: arm lock, trims only in MANUAL, flight timer, switch warning. The arm
// lock, its re-arm window and the EdgeTX behaviour they rely on: docs/development/radio-wizard.md
//
// Safety: the radio sends ARM only after it has seen the ARM control off with the throttle down and no tuning mode on, so
// neither power on in the ARM position nor lowering the throttle there arms.
//
// The order in which the logical switches are made matters (EdgeTX v2.12.6 switches.cpp:766-784): one that reads another
// gets its result of the same pass only when that one has a lower number. One that reads itself is a memory that changes
// in the pass its condition changes; a STICKY changes only in the 100 ms tick, but is the only one that comes back after
// an unexpected shutdown in flight.

import { BOX, ACRO, modeName } from './modes.js';
import { CHANNEL_RANGE_MIN, CHANNEL_RANGE_MAX } from './ranges.js';
import { findElement } from './templates.js';
import { cellModes } from './radioSetup.js';
import { INDENT } from './edgetxRead.js';
import { byCodeUnit } from './util.js';

export const TUNE_MODES = Object.freeze([BOX.AUTO_TUNE, BOX.AUTO_LEVEL_TRIM, BOX.SERVO_AUTOTRIM]);
const THROTTLE_LOW_PERCENT = -98;
const THROTTLE_RUN_PERCENT = -80;          // 10 % of the stick travel (-100..+100)
const TRIM_MODE_NONE = 31;                 // myeeprom.h:229; no trim offset, the buttons change nothing
const STICK_TRIMS = 4;                     // trim indices 0-3 = the four stick trims (order not checked: all four)
export const REARM_WINDOW = 50;                   // 0.1 s ticks: 5 s, INAV's window (fc_core.c:573-594)
export const STEP_MARGIN = 5;                     // % of the travel (-100..+100) an ARM step is narrower for arming
export const ARM_STEP_DELAY = 5;                  // 0.1 s: how long the element stands in the ARM step before it arms

// Percent of a channel (logical switch threshold) at the INAV pulse width us: EdgeTX output v gives
// 1500 + v / 2 us over CRSF (elrs.js edgetxToCrsf, crsfToInavMicros), v = percent x 1024 / 100.
function channelPercent(us) {
    return Math.round((us - 1500) / 5.12);
}

const occupied = (cell) => Boolean(cell) && (cell.value === ACRO || cellModes(cell.value).length > 0);
const hasMode = (cell, id) => Boolean(cell) && cellModes(cell.value).includes(id);

// Position of a latching switch the warning asks for, null = none. Candidates: positions without ARM and RTH; a
// position without any mode first, the middle first among those. A switch with ARM or RTH always gets one, any other
// switch only when it has a mode and a free position.
function warningPosition(element, cells) {
    if (!element || !['2pos', '3pos'].includes(element.type) || element.verified === false || element.edgetxSource || !cells) return null;
    const core = cells.some((c) => hasMode(c, BOX.ARM) || hasMode(c, BOX.NAV_RTH));
    if (!core && !cells.some(occupied)) return null;
    const candidates = cells.map((c, pos) => pos).filter((pos) => !hasMode(cells[pos], BOX.ARM) && !hasMode(cells[pos], BOX.NAV_RTH));
    const free = candidates.filter((pos) => !occupied(cells[pos]));
    const pick = (list) => (list.includes(1) && element.type === '3pos' ? 1 : list[0]);
    if (free.length) return pick(free);
    return core && candidates.length ? pick(candidates) : null;
}

const warnName = (element, pos) => {
    if (element.type === '3pos') return ['up', 'mid', 'down'][pos];
    return pos === 0 ? 'up' : 'down';
};

// Value in % a switch sends in a position (3POS -100/0/+100, 2POS -100/+100; mixer.cpp:335-345)
const positionPercent = (element, pos) => (element.type === '3pos' ? (pos - 1) * 100 : (pos === 0 ? -100 : 100));

// logical:   the model's logical switches ([[key, value], ...] each); the new ones are appended
// pair:      the "pressed" positions of two push buttons (["SA2", "SG2"]) that arm together
// step:      armStep() (edgetxModel.js), ARM on a step of a knob or slider or on a position of a multi-position switch
// windows:   "<channel>,<start>,<end>" -> logical switch the model already has for it
// tuning:    switch that is on while the pilot wants to tune in flight, null = none. In MANUAL tuning stays off: the change
//            of the flight mode would move the control surfaces by the trim.
// Returned: arm.mix = the extra CH5 lines behind the channel's switch line, null with a pair or a step; inFlight() adds a
// logical switch "armed, and the throttle was up since", call it once; lock = { on, thrLow, fell }, the ARM control,
// "throttle down" and "re-arm window open".
export function basics({ template, board, cells, ranges, logical, position, throttle = 'Thr', tuning = null, pair = null, step = null, windows = new Map() }) {
    const findings = [];
    const add = (entry) => `L${logical.push(entry)}`;
    const ls = (func, def, andsw = null, duration = 0, delay = 0) => add([['func', func], ['def', `"${def}"`],
        ...(andsw ? [['andsw', `"${andsw}"`]] : []), ...(delay ? [['delay', delay]] : []), ...(duration ? [['duration', duration]] : [])]);

    // Condition "one of these modes is on" from the channel windows of their ranges, null without any.
    const modesOn = (ids, without = () => false) => {
        const spans = new Map();
        ranges.filter((r) => ids.includes(r.id) && r.range.start < r.range.end && !without(r)).forEach((r) => {
            const list = spans.get(r.channel) || [];
            list.push([r.range.start, r.range.end]);
            spans.set(r.channel, list);
        });
        const parts = [];
        [...spans.keys()].sort((a, b) => a - b).forEach((channel) => {
            const merged = [];
            spans.get(channel).sort((a, b) => a[0] - b[0]).forEach(([s, e]) => {
                const last = merged[merged.length - 1];
                if (last && s <= last[1]) last[1] = Math.max(last[1], e);
                else merged.push([s, e]);
            });
            merged.forEach(([s, e]) => {
                const known = windows.get([channel, s, e].join());
                if (known) { parts.push(known); return; }
                const src = `ch(${channel - 1})`;
                if (s <= CHANNEL_RANGE_MIN && e >= CHANNEL_RANGE_MAX) parts.push('ON');
                else if (s <= CHANNEL_RANGE_MIN) parts.push(ls('FUNC_VNEG', `${src},${channelPercent(e)}`));
                else if (e >= CHANNEL_RANGE_MAX) parts.push(ls('FUNC_VPOS', `${src},${channelPercent(s)}`));
                else parts.push(ls('FUNC_VPOS', `${src},${channelPercent(s)}`, ls('FUNC_VNEG', `${src},${channelPercent(e)}`)));
            });
        });
        if (!parts.length) return null;
        if (parts.includes('ON')) return 'ON';
        return parts.slice(1).reduce((a, b) => ls('FUNC_OR', `${a},${b}`), parts[0]);
    };

    const timers = [];
    let flight = null;
    const addTimer = (flying) => {
        flight = flying;
        timers.push([['swtch', `"${flying}"`], ['mode', 'ON'], ['name', `"${board.timerNameMax >= 6 ? 'Flight' : 'Flt'}"`]]);
    };
    const throttleDown = (without) => {
        const thrLow = ls('FUNC_VNEG', `${throttle},${THROTTLE_LOW_PERCENT}`);
        const tune = modesOn(TUNE_MODES, without);
        if (tune === 'ON') findings.push({ level: 'error', code: 'ARM_LOCK_TUNING', text: 'AUTO TUNE, AUTO LEVEL TRIM or SERVO AUTOTRIM is on in every position of a control. The arm lock holds ARM back while one of them is on, so this model could never arm. Leave a position without them' });
        return { thrLow, ok: tune ? ls('FUNC_AND', `${thrLow},!${tune}`) : thrLow };
    };
    // A def that names a switch with a higher number: written as '' first, filled once that one exists
    const later = (func, text, ...rest) => {
        const at = logical.length;
        return { name: ls(func, '', ...rest), set: (name) => { logical[at][1][1] = `"${text(name)}"`; } };
    };
    const armAt = [];
    Object.keys(cells).forEach((sw) => cells[sw].forEach((c, pos) => { if (hasMode(c, BOX.ARM)) armAt.push({ sw, pos }); }));
    const armRange = ranges.find((r) => r.id === BOX.ARM);
    let arm = null;
    let armed = null;
    let lock = null;
    const armElement = armAt.length === 1 ? findElement(template, armAt[0].sw) : null;
    const disarmPos = armElement ? warningPosition(armElement, cells[armAt[0].sw]) : null;
    if (pair) {
        const elsewhere = Array.isArray(pair) ? armAt.filter((a) => !pair.includes(position(a.sw, a.pos))) : armAt;
        if (!armRange || elsewhere.length || !Array.isArray(pair) || pair.length !== 2 || pair[0] === pair[1]) {
            findings.push({ level: 'error', code: 'ARM_LOCK', text: 'The arm lock of a button pair needs ARM on its channel and on no switch position' });
        } else {
            const { thrLow, ok } = throttleDown();
            // armed is the toggle itself: set by a press while primed, reset by the next press. A STICKY reacts only to a
            // rising edge, so holding the buttons neither disarms nor arms again.
            const both = ls('FUNC_AND', `${pair[0]},${pair[1]}`);
            const ready = ls('FUNC_AND', `!${both},${ok}`);
            const primed = ls('FUNC_STICKY', `${ready},!${ok}`);
            const primeAny = later('FUNC_OR', (rescue) => `${primed},${rescue}`);
            const go = ls('FUNC_AND', `${both},${primeAny.name}`);
            armed = ls('FUNC_STICKY', `${go},${both}`);
            arm = { channel: armRange.channel, mix: null };
            const run = ls('FUNC_VPOS', `${throttle},${THROTTLE_RUN_PERCENT}`);
            const flying = ls('FUNC_STICKY', `${ls('FUNC_AND', `${armed},${run}`)},!${armed}`);
            addTimer(flying);
            const fell = ls('FUNC_AND', `${flying},!${armed}`, null, REARM_WINDOW);
            const rescue = ls('FUNC_STICKY', `${ls('FUNC_AND', `!${both},${fell}`)},!${fell}`);
            primeAny.set(rescue);
            lock = { on: both, thrLow, fell };
        }
    } else if (step && armRange) {
        // Arming needs inner (STEP_MARGIN inside the step) for 0.5 s, staying armed only outer: turning through the step does
        // not arm, and noise at a border disarms once and cannot arm again there
        const { thrLow, ok } = throttleDown();
        const outer = step.on || stepWindow(step, ls);
        const inner = step.on || innerWindow(step, ls);
        const away = ls('FUNC_AND', `!${outer},${ok}`, null, 0, 2);
        const seen = later('FUNC_OR', (primed) => `${away},${primed}`);
        const primed = ls('FUNC_AND', `${seen.name},${ok}`);
        seen.set(primed);
        const run = ls('FUNC_VPOS', `${throttle},${THROTTLE_RUN_PERCENT}`);
        // delayed by one tick each, so that the STICKY always sees them come on
        const airborne = later('FUNC_AND', (name) => `${name},${run}`, null, 0, 1);
        const landed = later('FUNC_AND', (name) => `!${name},!${name}`, null, 0, 1);
        const flying = ls('FUNC_STICKY', `${airborne.name},${landed.name}`);
        const window = later('FUNC_OR', (name) => `${primed},${name}`);
        const stands = ls('FUNC_AND', `${inner},${window.name}`, null, 0, ARM_STEP_DELAY);
        const go = ls('FUNC_OR', `${stands},${ls('FUNC_AND', `${inner},${flying}`)}`);
        const hold = later('FUNC_OR', (name) => `${go},${name}`);
        armed = ls('FUNC_AND', `${hold.name},${outer}`);
        [airborne, landed, hold].forEach((entry) => entry.set(armed));
        const fell = ls('FUNC_AND', `${flying},!${armed}`, null, REARM_WINDOW);
        window.set(fell);
        arm = { channel: armRange.channel, mix: null };
        addTimer(flying);
        lock = { on: outer, thrLow, fell };
    } else if (!armElement || !armRange || disarmPos === null) {
        findings.push({ level: 'error', code: 'ARM_LOCK', text: 'The arm lock needs ARM on exactly one position of a latching switch with a position without ARM' });
    } else {
        const on = position(armAt[0].sw, armAt[0].pos);
        // a tuning mode on another position of this switch does not count: ARM turns it off, and with it nothing could arm
        const { thrLow, ok } = throttleDown((r) => r.channel === armRange.channel
            && (r.range.end <= armRange.range.start || r.range.start >= armRange.range.end));
        // ahead of the switches that read it: after an unexpected shutdown the first pass must see it restored
        const flown = later('FUNC_STICKY', (names) => names);
        const seen = later('FUNC_OR', (name) => `!${on},${name}`);
        const primed = ls('FUNC_AND', `${seen.name},${ok}`);
        seen.set(primed);
        const may = ls('FUNC_OR', `${primed},${flown.name}`);
        const hold = later('FUNC_OR', (name) => `${may},${name}`);
        armed = ls('FUNC_AND', `${hold.name},${on}`);
        hold.set(armed);
        const run = ls('FUNC_VPOS', `${throttle},${THROTTLE_RUN_PERCENT}`);
        const airborne = ls('FUNC_AND', `${armed},${run}`, null, 0, 2);
        flown.set(`${airborne},${ls('FUNC_OR', `!${armed},${primed}`, null, 0, REARM_WINDOW)}`);
        addTimer(ls('FUNC_AND', `${flown.name},${armed}`));
        lock = { on, thrLow, fell: flown.name };
        // In the ARM position CH5 sends a disarm value until armed is on
        const line = (source, weight, swtch) => [['destCh', armRange.channel - 1], ['srcRaw', `"${source}"`], ['mltpx', 'REPL'], ['weight', weight], ['swtch', `"${swtch}"`]];
        arm = {
            channel: armRange.channel,
            mix: [line('MAX', positionPercent(armElement, disarmPos), on), line(armAt[0].sw, 100, armed)],
        };
        const disarmCell = cells[armAt[0].sw][disarmPos];
        if (occupied(disarmCell)) {
            const names = cellModes(disarmCell.value).map(modeName).join(', ') || 'ACRO';
            findings.push({ level: 'warn', code: 'ARM_LOCK_DISARM_MODE', text: `While the arm lock holds ARM back, ${armAt[0].sw} sends its ${warnName(armElement, disarmPos)} position: ${names} is on then. Give ${armAt[0].sw} a position without a mode` });
        }
    }

    // Trims only in MANUAL: another flight mode of the radio whenever the FC does not fly MANUAL (RTH beats MANUAL)
    const flightModes = [];
    const manual = modesOn([BOX.MANUAL]);
    let tuningOn = tuning;
    if (manual) {
        const rth = modesOn([BOX.NAV_RTH]);
        // not a negated logical switch: that is true in the first run after power on, which must be in flight mode 0, as
        // the STICKY results come back only there
        const stabilised = rth ? ls('FUNC_OR', `!${manual},${rth}`) : ls('FUNC_AND', `!${manual},!${manual}`);
        const trims = Array.from({ length: STICK_TRIMS }, (_, i) => i);
        if (trims.some((i) => i >= board.trimsPerFlightMode)) throw new Error('trim index beyond the board');
        flightModes.push([0, { name: 'Manual' }]);
        if (tuning) {
            tuningOn = ls('FUNC_AND', `${tuning},${stabilised}`);
            flightModes.push([1, { trims: radioTrims(template, board), name: 'Tuning', swtch: tuningOn }]);
        }
        flightModes.push([flightModes.length, { trims, name: board.flightModeNameMax >= 10 ? 'Stabilized' : 'Stab', swtch: stabilised }]);
    } else if (tuning) {
        flightModes.push([0, { name: 'Manual' }], [1, { trims: radioTrims(template, board), name: 'Tuning', swtch: tuning }]);
    }

    const switchWarning = Object.keys(cells).sort(byCodeUnit).map((sw) => {
        const element = findElement(template, sw);
        const pos = warningPosition(element, cells[sw]);
        return pos === null ? null : [sw, warnName(element, pos)];
    }).filter(Boolean);

    // "flying" that ends in the very pass armed does: with ARM on a switch the timer's own, with a pair or a step the memory
    // behind the timer only ends at a tick
    const inFlight = () => (pair || step ? ls('FUNC_AND', `${flight},${armed}`) : flight);

    return { arm, armed, inFlight, lock, tuning: tuningOn || null, timers, flightModes, switchWarning, findings };
}

// The same borders as the mix lines of the steps (source > border)
function stepWindow({ source, lo, hi }, ls) {
    const beyond = hi === null ? null : ls('FUNC_VPOS', `${source},${hi}`);
    if (lo === null) return ls('FUNC_AND', `!${beyond},!${beyond}`);
    return ls('FUNC_VPOS', `${source},${lo}`, beyond && `!${beyond}`);
}

function innerWindow({ source, lo, hi }, ls) {
    const below = hi === null ? null : ls('FUNC_VNEG', `${source},${hi - STEP_MARGIN}`);
    return lo === null ? below : ls('FUNC_VPOS', `${source},${lo + STEP_MARGIN}`, below);
}

function radioTrims(template, board) {
    const count = template.inventory.filter((e) => e.type === 'trim').length;
    if (count > board.trimsPerFlightMode) throw new Error('trim index beyond the board');
    return Array.from({ length: count }, (_, i) => i);
}

// entries: [key, [[name, value], ...]] each
export function keyedBlock(key, entries) {
    const lines = [...entries].flatMap(([k, values]) => [`${INDENT}${k}:`, ...values.map(([name, value]) => `${INDENT}${INDENT}${name}: ${value}`)]);
    return lines.length ? [`${key}:`, ...lines] : [];
}

export function flightModeLines(flightModes) {
    if (!flightModes.length) return [];
    const I2 = INDENT + INDENT;
    const lines = ['flightModeData:'];
    flightModes.forEach(([index, fm]) => {
        lines.push(`${INDENT}${index}:`);
        if (fm.trims) {
            lines.push(`${I2}trim:`);
            fm.trims.forEach((t) => lines.push(`${I2}${INDENT}${t}:`, `${I2}${I2}mode: ${TRIM_MODE_NONE}`));
        }
        lines.push(`${I2}name: "${fm.name}"`);
        if (fm.swtch) lines.push(`${I2}swtch: "${fm.swtch}"`);
    });
    return lines;
}

// Keys of the blocks for checkSchemaKeys (presets.js)
export function basicsSchemaBlocks({ timers, flightModes, switchWarning }) {
    const blocks = {};
    if (timers.length) blocks.timers = timers.map((kv) => kv.map(([k]) => k));
    if (flightModes.length) blocks.flightModeData = flightModes.map(([, fm]) => ['trim', 'name', 'swtch'].filter((k) => (k === 'trim' ? fm.trims : fm[k])));
    if (switchWarning.length) blocks.switchWarning = switchWarning.map(() => ['pos']);
    return blocks;
}
