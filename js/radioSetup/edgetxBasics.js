'use strict';

// The four basic functions every model of the Modes & Radio Wizard carries, after the IFWG OpenTX models (rebuilt,
// no file or text taken over): arm lock on the radio, trims only in MANUAL, flight timer, switch warning. Used by
// both generators (edgetxModel.js Custom, presets.js presets). Pure: no DOM, no file system, no MSP.
//
// EdgeTX v2.12.6, radio/src/...:
//   - Logical switches are computed every 10 ms in number order (evalLogicalSwitches switches.cpp:766-784); one
//     that reads another one gets its result of this pass when that one has a lower number, of the last pass
//     otherwise (getSwitch reads lsw[].state, switches.cpp:752-755). Every switch below reads only lower numbers,
//     so one pass sees one snapshot.
//   - STICKY and EDGE keep their memory in lastValue and change it only in the 100 ms tick
//     (logicalSwitchesTimerTick switches.cpp:1017-1105, called mixer.cpp:1373-1377), from the results of the last
//     pass. STICKY: state 0 watches the set input, state 1 the reset input; one "last" bit follows whichever is
//     watched, a rising edge of it switches over (:1059-1083). At power on state 0, last 0
//     (logicalSwitchesReset :1147-1158): a set input that is already on at the first tick counts as rising.
//   - After an unexpected shutdown the sticky results come back (lastValue = lsState, edgetx.cpp:1534-1541,
//     switches.cpp:475-483): an armed model stays armed when the radio restarts in the air. Wanted.
//   - Every change of a STICKY result marks the model dirty (lsState, switches.cpp:779-782): EdgeTX writes the model
//     file after arming and disarming, as it does for a changed global variable.
//   - A channel as source of a logical switch is the mixer value of the last run before limits (ex_chans,
//     mixer.cpp:1264-1266), compared with calc100toRESX(%) (switches.cpp:555-560); a stick raw, without trim
//     (getValueForLogicalSwitch :443-456).
//
// Arm lock. CH5 sends "armed" only when (1) the ARM switch was seen off after power on, (2) it then went to its ARM
// position, (3) the throttle was down (raw stick < -98 %, as IFWG) and no AUTO TUNE / AUTO LEVEL TRIM / SERVO
// AUTOTRIM was on. Built WITHOUT an EDGE switch (it fires at the first tick for a switch held since power on):
//   thrLow  VNEG  <throttle stick>, -98
//   tune    channel windows of the tuning modes (ranges below), OR'ed     only when the model has one
//   ok      AND   thrLow, !tune                                          = thrLow without tuning modes
//   ready   AND   !ARM, ok                     switch off, throttle down, no tuning
//   primed  STICKY ready, !ok                  set by ready, reset as soon as throttle up or tuning
//   primeAny OR   primed, rescue               rescue: the re-arm window below (a higher number: last pass)
//   go      AND   ARM, primeAny
//   latch   STICKY go, !ARM                    set by go, reset when the switch leaves ARM
//   armed   AND   latch, ARM                   "the radio sends ARM"; reused by the timer (and later stages)
//   block   AND   ARM, !armed                  CH5: MAX REPL to the disarm value
// primed can only be set while the switch is off (ready contains !ARM), so powering on with the switch in ARM never
// arms, and neither does lowering the throttle after the switch went to ARM: go rises only when the switch moves to
// ARM while primed. The throttle is sampled at the 100 ms ticks while the switch is still off and must stay down
// until then: throttle up less than 0.1 s before the switch, or a switch blip off-on shorter than 0.1 s, can slip
// through one tick; INAV still checks throttle and its other arming conditions itself (fc_core.c:208-400).
// CH5 keeps its switch source and gets one more line, MAX REPL to the value of a disarm position while block is on:
// leaving ARM disarms in the same 10 ms pass (the switch value itself), whatever the stickies do.
//
// Re-arm in flight, as INAV allows it after an accidental disarm (fc_core.c:573-594, 5 s): disarmed while the
// flight timer ran, the switch off and on again within 5 s arms without the throttle and tuning conditions.
//   (timer)  run, AND(armed, run), flying = STICKY(that, !armed)     flight timer, below
//   fell    AND   flying, !armed   duration 50 true for 5 s from the pass the model is disarmed while flying
//   quick   AND   !ARM, fell                   switch off inside the window
//   rescue  STICKY quick, !fell                set at the tick that sees quick, reset when the window ends
// fell comes after armed and flying, so it sees the disarm in the same pass, before the tick resets flying (flying
// is reset only at the tick, from that pass's !armed). "duration" holds a result for that many 0.1 s ticks from the
// moment it turns true, also when the condition is gone earlier, and ends it after them even when the condition
// stays (switches.cpp:624-659, timer counted down at each tick :1107-1112). The switch must still be seen off
// (quick contains !ARM); power on never arms: flying is 0 then (except a restored one after an unexpected
// shutdown in flight: then the window runs from power on, which is what a radio reset in the air needs).
// Flight modes do not split the memories: on a change without fade EdgeTX copies the logical switch state into the
// new flight mode (mixer.cpp:1179-1190; our flight modes have no fade).
//
// ARM on a pair of push buttons (the GX12 presets, SA + SG): both pressed together, in either order,
// arm; both pressed together again disarm. A single button does nothing for ARM. The pair takes the place of the ARM
// switch; throttle down and no tuning mode to arm, the re-arm window, the flight timer and the flight phase stay:
//   both    AND   <a pressed>, <b pressed>     the pair pressed ("SA2", "SG2")
//   ready   AND   !both, ok                    pair released, throttle down, no tuning
//   primed  STICKY ready, !ok                  as above
//   primeAny OR   primed, rescue
//   go      AND   both, primeAny               a press while primed
//   armed   STICKY go, both                    set by go, reset by the next press of the pair
// STICKY (switches.cpp v2.12.6 logicalSwitchesTimerTick, the STICKY branch): state 0 watches go, state 1 watches both,
// one "last" bit follows the watched input and only its rising edge switches over. Set by go, the last bit is 1 and
// both is still held: holding never resets; releasing clears the bit, the next press resets. After a disarm both is
// still held while armed watches go again (last 1): go stays or turns 0 without a rising edge, so holding never re-arms.
// The armed memory is the toggle itself: a press with the throttle up (primed reset or never set) changes nothing, so no
// "armed" request can wait for a later throttle-down. primed needs the pair seen released (ready contains !both):
// pressed at power on, or held while the throttle goes down, never arms. CH5 is MAX at the disarm value with one line
// MAX REPL to the ARM value on armed (presets.js), so CH5 sends ARM only through the lock and no block line is needed.
// Limits: the memories change at the 100 ms ticks only, so a press of the pair must last until a tick (a shorter overlap
// of the two buttons is not seen at all) and arming and disarming take effect up to 0.1 s after the press, not in the
// same pass as with a switch. After an unexpected shutdown the radio restores the sticky results as for the switch
// (armed stays armed when the radio restarts in the air); a normal power on or model load starts disarmed.
// quick (re-arm window) is AND !both, fell: the pair released inside the window, then pressed again.

import { BOX, ACRO, modeById } from './modes.js';
import { findElement } from './templates.js';
import { cellModes } from './radioSetup.js';
import { INDENT } from './edgetxRead.js';

export const TUNE_MODES = Object.freeze([BOX.AUTO_TUNE, BOX.AUTO_LEVEL_TRIM, BOX.SERVO_AUTOTRIM]);
export const THROTTLE_LOW_PERCENT = -98;          // IFWG Std L54 "Thr < -98"
export const THROTTLE_RUN_PERCENT = -80;          // 10 % of the stick travel (-100..+100)
export const TRIM_MODE_NONE = 31;                 // myeeprom.h:229; no trim offset, the buttons change nothing
export const STICK_TRIMS = 4;                     // trim indices 0-3 = the four stick trims (order not checked: all four)
export const REARM_WINDOW = 50;                   // 0.1 s ticks: 5 s, INAV's window (fc_core.c:573-594)

const RANGE_MIN = 900;
const RANGE_MAX = 2100;

// Percent of a channel (logical switch threshold) at the INAV pulse width us: EdgeTX output v gives
// 1500 + v / 2 us over CRSF (elrs.js edgetxToCrsf, crsfToInavMicros), v = percent x 1024 / 100.
export function channelPercent(us) {
    return Math.round((us - 1500) / 5.12);
}

const occupied = (cell) => Boolean(cell) && (cell.value === ACRO || cellModes(cell.value).length > 0);
const hasMode = (cell, id) => Boolean(cell) && cellModes(cell.value).includes(id);

// Position of a latching switch the warning asks for, null = none. Candidates: positions without ARM and RTH; a
// position without any mode first, the middle first among those. A switch with ARM or RTH always gets one, any other
// switch only when it has a mode and a free position.
export function warningPosition(element, cells) {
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

// basics({ template, board, cells, ranges, logical, position, throttle, tuning })
//   board:     EDGETX_BOARDS entry (flightModeNameMax, timerNameMax, trimsPerFlightMode)
//   cells:     resolveAssignment().cells of the model (switch -> cells)
//   ranges:    every mode range the FC gets with this model ({ id, channel, range: { start, end } })
//   logical:   the model's logical switches; the new ones are appended ([[key, value], ...] each)
//   position:  (sw, pos) -> EdgeTX switch position ("SF2")
//   tuning:    switch that is on while the pilot wants to tune in flight (presets.js, Maiden & Tuning: S1 at the top),
//              null = none. Tuning is on while it is on and MANUAL does not fly (an own logical switch, returned as
//              tuning): in MANUAL the trims of the radio stay as they are, a change of the flight mode there would
//              move the control surfaces by the trim. It gets a flight mode of its own BEFORE the stabilised one (the
//              lowest number with a true switch wins, edgetx.cpp:531-540) with every trim of the radio at
//              TRIM_MODE_NONE: the trim buttons then only work as switches (TrimThrUp ..., switches.cpp:718-721) and
//              move no trim (edgetx.cpp:575-579).
//   pair:      ARM on a pair of push buttons (header), their EdgeTX "pressed" positions (["SA2", "SG2"]), null = ARM on a
//              switch position of cells. With a pair, ARM in cells only on the pair's pressed positions; ARM's range
//              comes from ranges.
// No announcement of arming: the radio cannot know whether INAV accepted it.
// Returns { arm: { channel, mix } | null, armed, lock, tuning, timers, flightModes, switchWarning, findings }. mix: the extra
// CH5 line ([[key, value], ...]) to go right behind the channel's switch line, null with a pair. lock: { on, thrLow, fell },
// the ARM switch position (with a pair: "both pressed") and the logical switches "throttle down" and "re-arm window" for
// the button chain of the presets (null without arm lock). tuning: the switch "tuning on" (null without tuning). Lines of
// the blocks: basicsLines().
export function basics({ template, board, cells, ranges, logical, position, throttle = 'Thr', tuning = null, pair = null }) {
    const findings = [];
    const add = (entry) => `L${logical.push(entry)}`;
    const ls = (func, def, andsw = null, duration = 0) => add([['func', func], ['def', `"${def}"`],
        ...(andsw ? [['andsw', `"${andsw}"`]] : []), ...(duration ? [['duration', duration]] : [])]);

    // Condition "one of these modes is on" from the channel windows of their ranges, null without any.
    const modesOn = (ids) => {
        const windows = new Map();
        ranges.filter((r) => ids.includes(r.id) && r.range.start < r.range.end).forEach((r) => {
            const list = windows.get(r.channel) || [];
            list.push([r.range.start, r.range.end]);
            windows.set(r.channel, list);
        });
        const parts = [];
        [...windows.keys()].sort((a, b) => a - b).forEach((channel) => {
            const merged = [];
            windows.get(channel).sort((a, b) => a[0] - b[0]).forEach(([s, e]) => {
                const last = merged[merged.length - 1];
                if (last && s <= last[1]) last[1] = Math.max(last[1], e);
                else merged.push([s, e]);
            });
            merged.forEach(([s, e]) => {
                const src = `ch(${channel - 1})`;
                if (s <= RANGE_MIN && e >= RANGE_MAX) parts.push('ON');
                else if (s <= RANGE_MIN) parts.push(ls('FUNC_VNEG', `${src},${channelPercent(e)}`));
                else if (e >= RANGE_MAX) parts.push(ls('FUNC_VPOS', `${src},${channelPercent(s)}`));
                else parts.push(ls('FUNC_VPOS', `${src},${channelPercent(s)}`, ls('FUNC_VNEG', `${src},${channelPercent(e)}`)));
            });
        });
        if (!parts.length) return null;
        return parts.slice(1).reduce((a, b) => ls('FUNC_OR', `${a},${b}`), parts[0]);
    };

    // --- arm lock ---
    const timers = [];
    const armAt = [];
    Object.keys(cells).forEach((sw) => cells[sw].forEach((c, pos) => { if (hasMode(c, BOX.ARM)) armAt.push({ sw, pos }); }));
    const armRange = ranges.find((r) => r.id === BOX.ARM);
    let arm = null;
    let armed = null;
    let lock = null;
    const armElement = armAt.length === 1 ? findElement(template, armAt[0].sw) : null;
    const disarmPos = armElement ? warningPosition(armElement, cells[armAt[0].sw]) : null;
    if (pair) {
        // the pressed positions of the pair carry ARM in the cells (the core of the profile); ARM anywhere else is wrong
        const elsewhere = Array.isArray(pair) ? armAt.filter((a) => !pair.includes(position(a.sw, a.pos))) : armAt;
        if (!armRange || elsewhere.length || !Array.isArray(pair) || pair.length !== 2 || pair[0] === pair[1]) {
            findings.push({ level: 'error', code: 'ARM_LOCK', text: 'The arm lock of a button pair needs ARM on its channel and on no switch position' });
        } else {
            const thrLow = ls('FUNC_VNEG', `${throttle},${THROTTLE_LOW_PERCENT}`);
            const tune = modesOn(TUNE_MODES);
            const ok = tune ? ls('FUNC_AND', `${thrLow},!${tune}`) : thrLow;
            const both = ls('FUNC_AND', `${pair[0]},${pair[1]}`);
            const ready = ls('FUNC_AND', `!${both},${ok}`);
            const primed = ls('FUNC_STICKY', `${ready},!${ok}`);
            const primeAnyAt = logical.length;          // its def names rescue, which gets its number below
            const primeAny = ls('FUNC_OR', '');
            const go = ls('FUNC_AND', `${both},${primeAny}`);
            armed = ls('FUNC_STICKY', `${go},${both}`);
            arm = { channel: armRange.channel, mix: null };
            const run = ls('FUNC_VPOS', `${throttle},${THROTTLE_RUN_PERCENT}`);
            const flying = ls('FUNC_STICKY', `${ls('FUNC_AND', `${armed},${run}`)},!${armed}`);
            timers.push([['swtch', `"${flying}"`], ['mode', 'ON'], ['name', `"${board.timerNameMax >= 6 ? 'Flight' : 'Flt'}"`]]);
            const fell = ls('FUNC_AND', `${flying},!${armed}`, null, REARM_WINDOW);
            const rescue = ls('FUNC_STICKY', `${ls('FUNC_AND', `!${both},${fell}`)},!${fell}`);
            logical[primeAnyAt][1][1] = `"${primed},${rescue}"`;
            lock = { on: both, thrLow, fell };
        }
    } else if (!armElement || !armRange || disarmPos === null) {
        findings.push({ level: 'error', code: 'ARM_LOCK', text: 'The arm lock needs ARM on exactly one position of a latching switch with a position without ARM' });
    } else {
        const on = position(armAt[0].sw, armAt[0].pos);
        const thrLow = ls('FUNC_VNEG', `${throttle},${THROTTLE_LOW_PERCENT}`);
        const tune = modesOn(TUNE_MODES);
        const ok = tune ? ls('FUNC_AND', `${thrLow},!${tune}`) : thrLow;
        const ready = ls('FUNC_AND', `!${on},${ok}`);
        const primed = ls('FUNC_STICKY', `${ready},!${ok}`);
        const primeAnyAt = logical.length;              // its def names rescue, which gets its number below
        const primeAny = ls('FUNC_OR', '');
        const go = ls('FUNC_AND', `${on},${primeAny}`);
        const latch = ls('FUNC_STICKY', `${go},!${on}`);
        armed = ls('FUNC_AND', `${latch},${on}`);
        const block = ls('FUNC_AND', `${on},!${armed}`);
        arm = {
            channel: armRange.channel,
            mix: [['destCh', armRange.channel - 1], ['srcRaw', '"MAX"'], ['mltpx', 'REPL'], ['weight', positionPercent(armElement, disarmPos)], ['swtch', `"${block}"`]],
        };
        // the disarm position is one with a mode only when the switch has no free one (warningPosition)
        const disarmCell = cells[armAt[0].sw][disarmPos];
        if (occupied(disarmCell)) {
            const names = cellModes(disarmCell.value).map((id) => (modeById(id) || { name: `box #${id}` }).name).join(', ') || 'ACRO';
            findings.push({ level: 'warn', code: 'ARM_LOCK_DISARM_MODE', text: `While the arm lock holds ARM back, ${armAt[0].sw} sends its ${warnName(armElement, disarmPos)} position: ${names} is on then. Give ${armAt[0].sw} a position without a mode` });
        }

        // --- flight timer: counts while flying = armed and throttle given once (IFWG L33), stops at disarm ---
        const run = ls('FUNC_VPOS', `${throttle},${THROTTLE_RUN_PERCENT}`);
        const flying = ls('FUNC_STICKY', `${ls('FUNC_AND', `${armed},${run}`)},!${armed}`);
        timers.push([['swtch', `"${flying}"`], ['mode', 'ON'], ['name', `"${board.timerNameMax >= 6 ? 'Flight' : 'Flt'}"`]]);

        // --- re-arm window after a disarm in flight ---
        const fell = ls('FUNC_AND', `${flying},!${armed}`, null, REARM_WINDOW);
        const rescue = ls('FUNC_STICKY', `${ls('FUNC_AND', `!${on},${fell}`)},!${fell}`);
        logical[primeAnyAt][1][1] = `"${primed},${rescue}"`;
        lock = { on, thrLow, fell };
    }

    // --- trims only in MANUAL: FM1 whenever MANUAL is not what the FC flies (RTH beats MANUAL) ---
    const flightModes = [];
    const manual = modesOn([BOX.MANUAL]);
    let tuningOn = tuning;
    if (manual) {
        const rth = modesOn([BOX.NAV_RTH]);
        const flies = rth ? ls('FUNC_AND', `${manual},!${rth}`) : manual;
        const trims = Array.from({ length: STICK_TRIMS }, (_, i) => i);
        if (trims.some((i) => i >= board.trimsPerFlightMode)) throw new Error('trim index beyond the board');
        flightModes.push([0, { name: 'Manual' }]);
        if (tuning) {
            tuningOn = ls('FUNC_AND', `${tuning},!${flies}`);
            flightModes.push([1, { trims: radioTrims(template, board), name: 'Tuning', swtch: tuningOn }]);
        }
        flightModes.push([flightModes.length, { trims, name: board.flightModeNameMax >= 10 ? 'Stabilized' : 'Stab', swtch: `!${flies}` }]);
    } else if (tuning) {
        flightModes.push([0, { name: 'Manual' }], [1, { trims: radioTrims(template, board), name: 'Tuning', swtch: tuning }]);
    }

    // --- switch warning ---
    const switchWarning = Object.keys(cells).sort().map((sw) => {
        const element = findElement(template, sw);
        const pos = warningPosition(element, cells[sw]);
        return pos === null ? null : [sw, warnName(element, pos)];
    }).filter(Boolean);

    return { arm, armed, lock, tuning: tuningOn || null, timers, flightModes, switchWarning, findings };
}

// Every trim of the radio (the template's trims T1..Tn; "Tuning" sets them all), indices 0..n-1
function radioTrims(template, board) {
    const count = template.inventory.filter((e) => e.type === 'trim').length;
    if (count > board.trimsPerFlightMode) throw new Error('trim index beyond the board');
    return Array.from({ length: count }, (_, i) => i);
}

// YAML lines of the blocks, in the layout of edgetxModel.js (yaml_tree_walker.cpp)
export function timersLines(timers) {
    if (!timers.length) return [];
    return ['timers:', ...timers.flatMap((kv, i) => [`${INDENT}${i}:`, ...kv.map(([k, v]) => `${INDENT}${INDENT}${k}: ${v}`)])];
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

export function switchWarningLines(switchWarning) {
    if (!switchWarning.length) return [];
    return ['switchWarning:', ...switchWarning.flatMap(([sw, pos]) => [`${INDENT}${sw}:`, `${INDENT}${INDENT}pos: ${pos}`])];
}

// Keys of the blocks for checkSchemaKeys (presets.js)
export function basicsSchemaBlocks({ timers, flightModes, switchWarning }) {
    const blocks = {};
    if (timers.length) blocks.timers = timers.map((kv) => kv.map(([k]) => k));
    if (flightModes.length) blocks.flightModeData = flightModes.map(([, fm]) => ['trim', 'name', 'swtch'].filter((k) => (k === 'trim' ? fm.trims : fm[k])));
    if (switchWarning.length) blocks.switchWarning = switchWarning.map(() => ['pos']);
    return blocks;
}
