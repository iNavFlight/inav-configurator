'use strict';

// Channel-saving EdgeTX preset models for the Modes & Radio Wizard ("Maiden & Tuning" and
// "Flight & Navigation"), offered next to the switch-per-channel model of edgetxModel.js.
// Pure: no DOM, no file system, no MSP. Returns the model text and the INAV mode ranges that
// belong to it; nothing here touches the radio or the FC.
//
// Principle (after the IFWG OpenTX models, rebuilt, no file or text taken over): several modes
// share one channel; each switch combination gives the channel one fixed value ("level"), and a
// priority decides which combination wins. Built here WITHOUT global variables and special
// functions: every level is one mix line "MAX x weight", multiplex REPLACE, switched by a switch
// position or a logical switch AND. EdgeTX evaluates the lines of a channel in order, inactive
// lines are skipped, a REPLACE line overwrites everything before it (mixer.cpp:884-887, 945-986,
// 1070-1081), so the LAST active line wins = the highest priority sits at the bottom.
// The mixer is stateless: the value follows the switches from the first mixer run on, there is no
// remembered GVar that could start wrong (the IFWG model starts GV3 at a fixed value until a
// special function fires). Logical switches are evaluated at the start of the same mixer run
// from the same switch snapshot (mixer_task.cpp:246, mixer.cpp:770-775), so an AND line never
// sees half of a switch change.
//
// Fixed core on every preset (as the IFWG models): CH5 ARM (its own two-level switch: ELRS sends CH5 as
// one bit), CH6 the priority mode channel: stabilisation, NAV RTH as its highest level, NAV LAUNCH, and the navigation
// modes that still fit. The RTH level carries ANGLE (a pilot RTH that cannot engage, e.g. without home fix, flies
// ANGLE), and so does the LAUNCH level (after the launch the aircraft levels itself until the switch goes back).
// Priority on CH6 = INAV's own order (inav navigation.c:6213-6274, maintenance-10.x) with LAUNCH between the
// navigation modes and the stabilisation: RTH > MANUAL > LAUNCH > WP > POSHOLD > CRUISE > ANGLE / ACRO.
//   - LAUNCH sits on CH6 so that it can never be on together with RTH or MANUAL: in INAV it beats every navigation
//     mode, RTH included (navigation.c:6134-6145), and it would keep an RTH from engaging while it runs. Below MANUAL
//     and RTH, the RTH and MANUAL positions take it away. INAV starts a launch only from a box that was on while
//     disarmed (canActivateLaunchMode, navigation.c:6296-6299), so the switch does nothing in flight.
//   - LAUNCH above the navigation modes on CH6: a navigation mode that is always selected (the 3-position navigation
//     switch of the GX12 family) does not block it. Navigation modes on another channel (FUNC / NAV) stay on, and
//     INAV refuses to arm with one of them on (navigation.c:6397-6400).
// Navigation levels carry ANGLE as well, so a navigation mode that cannot engage (no GPS) falls back to ANGLE instead
// of ACRO. A navigation mode on another channel does so through CH6: its switch position puts CH6 on the ANGLE level
// (above ACRO, below everything else), so ANGLE and every other mode keep one range. With MANUAL, LAUNCH or RTH on CH6
// INAV's own priority decides against the navigation mode of the other channel (RTH and MANUAL beat WP / POSHOLD /
// CRUISE, navigation.c:6233-6249; a navigation mode blocks arming, so it cannot start together with LAUNCH).
// Further channels (navigation modes that do not fit CH6, tuning, OSD, functions) take the lowest free channels from
// CH7 on that no hard user has (reservedChannels).
//
// Levels: at most 6 per channel, the 6 bins of ExpressLRS "Hybrid" 3-bit switch channels
// (elrs.js). The weights put every level in the middle of a bin, so the receiver outputs one of
// the fixed values 1000/1275/1425/1575/1725/2000 us (centre 1500 us for 3/5 levels); the INAV
// ranges keep >= MIN_MARGIN_US to every level in Hybrid, Wide and Full Res (checked on every call).
// The source is a constant (MAX), so there is no jitter at all: the margin only has to absorb the
// different quantisation of the ELRS modes (largest deviation 33 us, CH12 in Hybrid).
// The mode channel CH6 alone may take a seventh level (as the IFWG models, which put their seven
// levels 25 us from the range edges): the centre of ELRS "7pos" (1500 us in Hybrid) between the bins 1425 and 1575. It
// keeps MODE_MIN_MARGIN_US = 25 us instead of MIN_MARGIN_US in Hybrid, Wide and Full Res (MODE_LEVELS_7, checked on every
// call); every other channel, the knobs and the Custom model keep MIN_MARGIN_US. The GX12 family uses it for NAV WP, so
// its Flight & Navigation needs 4 AUX channels as the others.

import { BOX, MODES, modeById, modeName } from './modes.js';
import { findElement } from './templates.js';
import { PROFILES, presetProfile } from './profiles.js';
import { resolveAssignment, cellModes, armPair, armPlace, armCountText } from './radioSetup.js';
import { validateRanges, armTuneFindings, switchModes } from './validate.js';
import { MIN_MARGIN_US, FIRST_AUX_CHANNEL, RC_CHANNEL_COUNT, MAX_MODE_ACTIVATION_CONDITION_COUNT } from './ranges.js';
import {
    EDGETX_BOARDS, EDGETX_STICK_SOURCES, DEFAULT_MODEL_NAME, DEFAULT_RCMAP, nextModelPath, parseRcmap, cleanName,
    customSwitchesLines, knobMixes, modelBoard, edgetxSwitchPosition, armStep, MAX_LOGICAL_SWITCHES,
} from './edgetxModel.js';
import { EOL, INDENT } from './edgetxRead.js';
import { coreReservedFinding, blockedChannels } from './reserved.js';
import { basics, timersLines, flightModeLines, switchWarningLines, basicsSchemaBlocks, TUNE_MODES } from './edgetxBasics.js';
import { ELRS_MODES, ELRS_SWITCH_LAST_CHANNEL, levelMicros } from './elrs.js';
// knobs.js imports this file as well; both only use the other's exports inside functions
import { KNOB_SOURCES, stepThresholds } from './knobs.js';
import { ETHOS_RADIOS } from './radios.js';

export const PRESETS = Object.freeze(['maidenTuning', 'flightNav']);
export const PRESET_STAGE = Object.freeze({ maidenTuning: 'proving', flightNav: 'mission' });

// Mix weights (%) per level count. Received INAV us per ELRS mode, hand-checked in the tests:
//   -100: 1000 (Hybrid/Wide) / 988 (Full Res); -44: 1275 / 1270 (Wide) / 1275; -15: 1425 / 1428 / 1423;
//   0: 1500 / 1508 / 1500; 15: 1575 / 1571 / 1576; 44: 1725 / 1730 / 1725; 100: 2000 / 2000 / 2011.
export const LEVEL_WEIGHTS = Object.freeze({
    2: Object.freeze([-100, 100]),
    3: Object.freeze([-100, 0, 100]),
    4: Object.freeze([-100, -44, 44, 100]),
    5: Object.freeze([-100, -44, 0, 44, 100]),
    6: Object.freeze([-100, -44, -15, 15, 44, 100]),
});
// INAV range edges (25 us grid, 900..2100): level i owns [edges[i], edges[i + 1]). Between two
// levels the edge is the grid point nearest the middle of their Hybrid values.
// 2 and 3 levels are identical to positionEdges() of a plain 2-/3-position switch.
export const LEVEL_EDGES = Object.freeze({
    2: Object.freeze([900, 1500, 2100]),
    3: Object.freeze([900, 1250, 1750, 2100]),
    4: Object.freeze([900, 1150, 1500, 1875, 2100]),
    5: Object.freeze([900, 1150, 1400, 1625, 1875, 2100]),
    6: Object.freeze([900, 1150, 1350, 1500, 1650, 1875, 2100]),
});
export const MAX_LEVELS = 6;
// The seven levels of the mode channel CH6 (only there). Received INAV us per ELRS mode on CH6 (levelMicros, hand-checked
// in the tests): -100 1000 / 1000 / 988; -44 1275 / 1270 / 1275; -16 1425 / 1412 / 1418; 0 1500 / 1508 / 1500;
// 16 1575 / 1587 / 1581; 44 1725 / 1730 / 1725; 100 2000 / 2000 / 2011. The Wide steps around the centre are 16 us
// (1492, 1508), so the centre level spans 1500..1508 and the edges 1475 / 1550 leave exactly 25 us to it; -16 / 16
// instead of -15 / 15 keep 25 us on the other side (1550 - 1575, 1425 - 1475 = 50). No 25 us grid allows more than 25 us
// for seven levels (searched over all integer weights).
export const MODE_LEVELS_7 = Object.freeze({
    weights: Object.freeze([-100, -44, -16, 0, 16, 44, 100]),
    edges: Object.freeze([900, 1150, 1350, 1475, 1550, 1650, 1875, 2100]),
});
export const MODE_MAX_LEVELS = 7;
export const MODE_MIN_MARGIN_US = 25;

// Announcements, spoken by the voices of voices.js: their files are named <voice id><sound>.wav, so 6 characters at most.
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

// YAML keys this generator may emit, per board schema (EdgeTX v2.12.5 radio/src/storage/yaml/):
//   x10:    header.name 463; mixData destCh 491 srcRaw 492 mltpx 495 weight 500 swtch 502;
//           limitData.name 521; logicalSw func 555 def 556 andsw 559; customFn swtch 320 func 321 def 322;
//           top level mixData 918 limitData 919 logicalSw 923 customFn 924
//   gx12:   header.name 420; mixData 446 447 450 455 457; limitData.name 476; logicalSw 510 511 514;
//           customFn 281 282 283; top level 869 870 874 875, customSwitches 909, cfsGroupOn 910
//   128x64: header.name 396; mixData 422 423 426 431 433; limitData.name 452; logicalSw 486 487 490;
//           customFn 268 269 270; top level 831 832 836 837
// Basic functions (edgetxBasics.js), EdgeTX v2.12.6, struct line of timers swtch / mode / name, flightModeData trim / name /
// swtch (trim_t.mode one struct above), top level timers / flightModeData / switchWarning (pos: yaml_datastructs_funcs.cpp:1550-1554):
//   x10 472 474 482, 586 587 588, top 899 926 929;  gx12 427 429 437, 541 542 543, top 850 877 880;
//   128x64 403 405 413, 517 518 519, top 812 839 842;  tx16smk3 498 500 508, 612 613 614, top 939 966 969;
//   tx15 497 499 507, 611 612 613, top 938 965 968;  t15 481 483 491, 595 596 597, top 917 944 947;
//   t15pro, t15h7 496 498 506, 610 611 612, top 937 964 967
const COMMON_KEYS = Object.freeze({
    header: ['name'],
    timers: ['swtch', 'mode', 'name'],
    mixData: ['destCh', 'srcRaw', 'mltpx', 'weight', 'swtch'],
    limitData: ['name'],
    // duration (re-arm window of edgetxBasics.js), v2.12.6: x10 564, gx12 519, 128x64 495, tx16smk3 590, tx15 589,
    // t15 573, t15pro / t15h7 588; delay (ARM on a step) the line before it
    logicalSw: ['func', 'def', 'andsw', 'delay', 'duration'],
    customFn: ['swtch', 'func', 'def'],
    flightModeData: ['trim', 'name', 'swtch'],
    switchWarning: ['pos'],
    // in-flight tuning (IFWG stage 2), v2.12.6: struct_GVarData name / min / max / popup = its first four lines from
    // x10 596, gx12 551, 128x64 527, tx16smk3 622, tx15 621, t15 605, t15pro / t15h7 620; top level gvars x10 930,
    // gx12 881, 128x64 843, tx16smk3 970, tx15 969, t15 948, t15pro / t15h7 968
    gvars: ['name', 'min', 'max', 'popup'],
});
// EdgeTX v2.12.6, the same keys (header.name, mixData, limitData.name, logicalSw, customFn as above):
//   tx16smk3: header.name 489; mixData 517 518 521 526 528; limitData.name 547; logicalSw 581 582 585;
//             customFn 334 335 336; top level 958 959 963 964, customSwitches 999, cfsGroupOn 1000
//   tx15:     header.name 488; mixData 516 517 520 525 527; limitData.name 546; logicalSw 580 581 584; customFn
//             333 334 335; top level 957 958 962 963, customSwitches 998, cfsGroupOn 999
//   t15:      header.name 472; mixData 500 501 504 509 511; limitData.name 530; logicalSw 564 565 568; customFn 328
//             329 330; top level 936 937 941 942, customSwitches 975 (no colour fields, 896-903), cfsGroupOn 976
//   t15pro, t15h7: header.name 487; mixData 515 516 519 524 526; limitData.name 545; logicalSw 579 580 583;
//             customFn 333 334 335; top level 956 957 961 962, customSwitches 997, cfsGroupOn 998
//   boxer:    schema 128x64 as the Pocket
const WITH_FUNCTION_SWITCHES = Object.freeze({ ...COMMON_KEYS, customSwitches: null, cfsGroupOn: null });
export const PRESET_SCHEMA_KEYS = Object.freeze({
    x10: Object.freeze({ ...COMMON_KEYS }),
    gx12: Object.freeze({ ...COMMON_KEYS, customSwitches: null, cfsGroupOn: null }),
    pocket: Object.freeze({ ...COMMON_KEYS }),
    tx16smk3: WITH_FUNCTION_SWITCHES,
    tx15: WITH_FUNCTION_SWITCHES,
    t15: WITH_FUNCTION_SWITCHES,
    t15pro: WITH_FUNCTION_SWITCHES,
    t15h7: WITH_FUNCTION_SWITCHES,
    boxer: Object.freeze({ ...COMMON_KEYS }),
});

// EdgeTX limits (dataconstants.h): 64 mixes, 64 logical switches, 64 special functions per model
// (array sizes x10:918, 923, 924).
const MAX_MIXES = 64;
const MAX_CUSTOM_FUNCTIONS = 64;
const MAX_CONDITIONS = 4;       // of one line, each beyond the first a logical switch
export const FIRST_FREE_CHANNEL = 7;

// --- preset definitions ---------------------------------------------------------------------------
// Derived by hand from the stages in profiles.js (Maiden & Tuning = 'proving', Flight & Navigation =
// 'mission'): the same modes on the same switch positions, only packed onto fewer channels.
// Channel kinds:
//   direct: the switch itself is the mix source (weight 100); its levels are the switch positions
//           with the modes of the stage cells.
//   levels: levels low -> high (modes, optional say), base = level without any active line, lines
//           in rising priority; when = one or more conditions (several = logical switches AND). rth: the
//           line of the core RTH position.
//   knob:   the template's knob as source, cut on the radio into equal steps (knobs.js technique): level k from
//           the k-th border of the travel on (stepThresholds), every level one constant value.
//   tuning: 'select' = Adj P (the parameter of the in-flight tuning, 6 levels from a global variable), 'value' =
//           Adj V (+100 / 0 / -100 from the rudder trim buttons). Only in "Maiden & Tuning".
// A condition of a line is a switch position [switch, positionIndex], one marked as holding() (tuningOff()), or
// one of the conditions below, which the generator makes itself: ARMED (the radio sends ARM, the arm lock of
// edgetxBasics.js), CHOSEN (a tuning parameter is chosen), LEFT / BEFORE.
//
// LEFT / BEFORE: one position carries NAV LAUNCH before the launch and a navigation mode after it (Pocket and Boxer, SC Up).
// LEFT is on from the moment the line's own position (its first condition) was left in flight until the radio disarms,
// BEFORE is "not LEFT". A logical switch that reads itself, as the memories of the arm lock (edgetxBasics.js):
//   left  OR  !<position>, left   AND switch in flight (armed, and the throttle was above 10 % since; basics() inFlight)
//   - In flight, not armed: on the ground with the throttle down a navigation mode with automatic throttle would start the
//     motor (inav mixer.c:975-1007, nav_overrides_motor_stop ALL_NAV). Until the throttle was up the position is NAV LAUNCH,
//     however often the switch moves, except when armed again within the 5 s after a flight in which the arm lock
//     lets the pilot arm again in the air. Throttle down in a glide does not end the flight.
//   - No STICKY: that one takes its inputs only at the 100 ms tick, so it misses a short way out of the position and could
//     be restored as set after a restart while disarmed. The AND switch ends in the pass armed does, and the lines that
//     read left (lower numbers) follow one pass later, some 20 ms in all. So a navigation mode that would block arming is
//     never sent disarmed, whatever happened before.
//   - Both lines go through a logical switch that reads the same left of the same pass, so the way back into the position
//     never sends NAV LAUNCH for a pass (and never announces it).
//   - After the launch with the switch still in the position nothing changes: LAUNCH+ANGLE until the pilot moves it.
//   - A radio that restarts in flight stays armed (arm lock), left starts off: the position gives LAUNCH+ANGLE, which does
//     nothing in flight, so ANGLE flies until the switch is moved out and back. The same after a disarm in flight.
//   - A change of the flight mode of the radio copies the states of all logical switches, left as well.
const lv = (modes, say) => Object.freeze({ modes: Object.freeze(modes), say });
const at = (sw, pos) => Object.freeze([sw, pos]);
// The position of a navigation mode, on a line that takes the tuning modes away as CHOSEN does: AUTO TUNE, AUTO LEVEL TRIM
// and SERVO AUTOTRIM of INAV would learn from the autopilot's turns. The definitions leave these lines out, tuningOff()
// makes them for the preset and for the pilot's changes on it.
const holding = (sw, pos) => Object.freeze([sw, pos, true]);
// fallback: a line of the mode channel that only gives the ANGLE level for a navigation mode on another channel
const line = (when, level, rth = false, fallback = false) => Object.freeze({ when: Object.freeze(when), level, rth, fallback });
export const ARMED = '@armed';
export const CHOSEN = '@chosen';
const LEFT = '@left';
const BEFORE = '!@left';

// CH6 levels, low -> high: MANUAL 1000 us at the bottom, RTH 2000 us at the top as IFWG; ANGLE and every level above
// it carry ANGLE, so ANGLE is one range. POSHOLD below LAUNCH.
const LV_RTH = lv([BOX.NAV_RTH, BOX.ANGLE]);
const LV_LAUNCH = lv([BOX.NAV_LAUNCH, BOX.ANGLE]);
const LV_NAV = Object.freeze([lv([BOX.MANUAL]), lv([], ACRO_SOUND), lv([BOX.ANGLE]), lv([BOX.NAV_POSHOLD, BOX.ANGLE]), LV_LAUNCH, LV_RTH]);
// lines of the mode channel: (ANGLE for the positions of the navigation modes on another channel) < POSHOLD < LAUNCH <
// MANUAL < RTH. poshold, launch: the conditions of their line
const navLines = (c, poshold, launch, elsewhere = []) => [line([c.s1], 1), ...elsewhere.map((pos) => line([pos], 2, false, true)),
    line(poshold, 3), line(launch, 4), line([c.s2], 0), line([c.rth], 5, true)];
// OSD on the knob S1 as IFWG Std CH8: OSD OFF, the default layout (no mode), ALT 1, ALT 2, ALT 3 (top = tuning)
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
// CRUISE and WP, which do not fit CH6, on another channel WITHOUT ANGLE: their positions put CH6 on its ANGLE
// level instead (navLines elsewhere, above ACRO, below everything else), as their levels did on CH6. So ANGLE keeps one
// range on CH6, and every mode of a preset one range (mode_range_logic_operator AND works as with OR).
const LV_CRUISE = lv([BOX.NAV_CRUISE]);
const LV_WP = lv([BOX.NAV_WP]);

// --- the three patterns, built on the core of profiles.js, so a change of the core there stays one line. The switches
// of the stage cells are named here as in the stages.
function coreOf(id) {
    const { ARM, STAB, RTH } = PROFILES[id].core;
    return { arm: ARM.sw, rthSw: RTH.sw, s1: at(STAB.sw, 1), s2: at(STAB.sw, 2), rth: at(RTH.sw, RTH.pos) };
}

// CH5 ARM: on the pair of push buttons when there is one, else on the core's ARM switch
function armChannel(c, pair = null) {
    return pair ? { role: 'ARM', name: 'ARM', channel: 5, pair: Object.freeze(pair.slice()) } : { role: 'ARM', name: 'ARM', channel: 5, direct: c.arm };
}

// IFWG stage 2 on every preset: the OSD layouts on the knob S1 (OSD_CHANNEL), MULTI FUNCTION only while
// armed, the button chain of stick commands (PRESET_BUTTONS); "Maiden & Tuning" also the in-flight tuning (Adj P /
// Adj V) with the tuning channel neutral while a parameter is chosen.

// TX16S Mark III = Horus: proving SC Up AUTO LEVEL TRIM / Down AUTO TUNE, SE Up NAV LAUNCH, SG Up SERVO AUTOTRIM;
// mission SB Up CRUISE / Down WP, SE Up NAV LAUNCH, SH MULTI FUNCTION (SC without a mode); both SD Up POSHOLD, where TUNE
// is neutral
// Channels: Maiden & Tuning ARM, MODE, TUNE, OSD, Adj P, Adj V (6 as IFWG Pro); Flight & Navigation ARM, MODE, FUNC
// (CRUISE / WP of SB with MULTI FUNCTION), OSD (4 as IFWG Std).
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
            // SB Up CRUISE / Down WP (one switch: never both), each with and without MULTI FUNCTION: 6 levels, ordered so
            // that every mode is one range: none, CRUISE, CRUISE + MF, MF, WP + MF, WP
            { role: 'FUNC', name: 'FUNC', base: 0,
                levels: [lv([]), LV_CRUISE, lv([BOX.NAV_CRUISE, BOX.MULTI_FUNCTION]), lv([BOX.MULTI_FUNCTION]),
                    lv([BOX.NAV_WP, BOX.MULTI_FUNCTION]), LV_WP],
                lines: [line([at(c.cruise, 0)], 1), line([at(c.cruise, 2)], 5), line(mf, 3), line([...mf, at(c.cruise, 0)], 2),
                    line([...mf, at(c.cruise, 2)], 4)] },
            OSD_CHANNEL,
        ]),
    });
}

// TX15 and Jumper T15 = GX12 with their buttons: nav = the 3-position switch for the navigation modes (proving: Up POSHOLD,
// Down AUTO TUNE, Mid without a mode), the RTH switch's Up NAV LAUNCH; proving trim = the position of a latching switch for
// AUTO LEVEL TRIM (off at nav Up, and AUTO TUNE beats it as in INAV, rc_modes.c:132-137); mission the button pressed MULTI
// FUNCTION, mc on MISSION CHANGE.
// Channels: Maiden & Tuning ARM, MODE, TUNE, OSD, Adj P, Adj V (6 as IFWG Pro); Flight & Navigation ARM, MODE, FUNC, OSD
// (4 as IFWG Std): the mode channel takes its seventh level (MODE_LEVELS_7) for WP of the navigation switch's
// Down, next to POSHOLD of its Mid; FUNC carries its CRUISE (Up) with MULTI FUNCTION and MISSION CHANGE. MISSION CHANGE
// works together with WP (inav navigation.c:5622-5651, maintenance-10.x: while it is on it blocks WP and steps the mission
// on WP's rising edge), and WP on CH6 is on together with every level of FUNC. MULTI FUNCTION is on together with
// everything. CRUISE beats MISSION CHANGE (8 states would not fit FUNC): both are only on together while the navigation
// switch is Up, so WP is off, and then MISSION CHANGE does nothing (updateWpMissionChange() only blocks WP and steps on
// WP's edge); a mission index stepped before is loaded as when MISSION CHANGE is released.
const LV_NAV7 = Object.freeze([lv([BOX.MANUAL]), lv([], ACRO_SOUND), lv([BOX.ANGLE]), lv([BOX.NAV_POSHOLD, BOX.ANGLE]),
    lv([BOX.NAV_WP, BOX.ANGLE]), LV_LAUNCH, LV_RTH]);
// ARM on two push buttons pressed together where the core of the profile has it so (profiles.js core.ARM.pair,
// edgetxBasics.js "ARM on a pair of push buttons": SA and SG pressed together arm and disarm). Only these pairs: ARM
// stays forbidden on a single button (validate.js ARM_NOT_LATCHING), and the generator checks a pair itself
// (ARM_PAIR). GX12: SA front left, SG shoulder left, both push buttons (templates.js). MISSION CHANGE is on SD, the
// other free push button: with SG held for it, a single press of SA would disarm.
export const ARM_PAIRS = Object.freeze(Object.fromEntries(Object.keys(PROFILES).filter((id) => armPair(PROFILES[id]))
    .map((id) => [id, Object.freeze(armPair(PROFILES[id]).slice())])));

// ARM on the core's pair when the profile has one, else on the core's ARM switch.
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
            // (ANGLE for CRUISE on FUNC) < POSHOLD < WP < LAUNCH < MANUAL < RTH
            { role: 'MODE', name: 'MODE', channel: 6, levels: LV_NAV7, base: 2,
                lines: [line([c.s1], 1), line([at(nav, 0)], 2, false, true), line([at(nav, 1)], 3), line([at(nav, 2)], 4),
                    line(launch, 5), line([c.s2], 0), line([c.rth], 6, true)] },
            // none, MISSION CHANGE, MC + MULTI FUNCTION, MF, CRUISE + MF, CRUISE: every mode one range
            { role: 'FUNC', name: 'FUNC', base: 0,
                levels: [lv([]), lv([BOX.MISSION_CHANGE]), lv([BOX.MISSION_CHANGE, BOX.MULTI_FUNCTION]), lv([BOX.MULTI_FUNCTION]),
                    lv([BOX.NAV_CRUISE, BOX.MULTI_FUNCTION]), LV_CRUISE],
                lines: [line([at(mc, 1)], 1), line([multi(button), ARMED], 3), line([multi(button), ARMED, at(mc, 1)], 2),
                    line([at(nav, 0)], 5), line([multi(button), ARMED, at(nav, 0)], 4)] },
            OSD_CHANNEL,
        ]),
    });
}

// Boxer = Pocket with its push button SF: proving SC Up NAV LAUNCH before the launch and POSHOLD once SC was moved out of it
// in flight (LEFT), SD Down AUTO TUNE but not at SC Up, the button pressed MULTI FUNCTION; mission SC Up POSHOLD, SD Down
// NAV LAUNCH, the button pressed MULTI FUNCTION
// Channels: Maiden & Tuning ARM, MODE, FUNC (AUTO TUNE, MULTI FUNCTION), OSD, Adj P, Adj V (6 as IFWG Pro); Flight &
// Navigation ARM, MODE (POSHOLD, LAUNCH on SD), FUNC, OSD (4 as IFWG Std).
function pocketStyle(id, button = 'SF') {
    const c = coreOf(id);
    const up = at(c.rthSw, 0);
    return Object.freeze({
        maidenTuning: Object.freeze([
            armChannel(c),
            { role: 'MODE', name: 'MODE', channel: 6, levels: LV_NAV, base: 2, lines: navLines(c, [up, LEFT], [up, BEFORE]) },
            // AUTO TUNE shares the channel with MULTI FUNCTION: SC Up (tuningOff()) and a chosen parameter take
            // AUTO TUNE away, not MULTI FUNCTION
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
    // proving: SC Up AUTO LEVEL TRIM / Down AUTO TUNE, SD Up POSHOLD, SE Up NAV LAUNCH, SG Up SERVO AUTOTRIM
    // mission: SB Up CRUISE / Down WP, SD Up POSHOLD, SE Up NAV LAUNCH, SH pressed MULTI FUNCTION
    horus: horusStyle('horus'),
    // proving: SC Up POSHOLD / Down AUTO TUNE, SF Down AUTO LEVEL TRIM, SE Up NAV LAUNCH (SE Down = core RTH)
    // mission: SC Up CRUISE / Mid POSHOLD / Down WP, SE Up NAV LAUNCH, SH MULTI FUNCTION, SD MISSION CHANGE
    // both: ARM on SA + SG pressed together (ARM_PAIRS)
    gx12: buttonsStyle('gx12', 'SC', 'SH', 'SD', at('SF', 2)),
    // proving: SC Up NAV LAUNCH, after the launch POSHOLD (SC Down = core RTH), SD Down AUTO TUNE, SE pressed MULTI FUNCTION
    // mission: SC Up POSHOLD, SD Down NAV LAUNCH, SE pressed MULTI FUNCTION
    pocket: pocketStyle('pocket', 'SE'),
    tx16smk3: horusStyle('tx16smk3'),
    tx15: buttonsStyle('tx15', 'SC'),
    t15: buttonsStyle('t15', 'SD'),
    boxer: pocketStyle('boxer'),
};

// With the Ethos rows that have the layout of one of these radios (radios.js layoutOf); their model: ethosModel.js
export const PRESET_DEFS = Object.freeze({
    ...BUILT_IN_DEFS,
    ...Object.fromEntries(ETHOS_RADIOS.filter((row) => row.layoutOf).map((row) => [row.id, BUILT_IN_DEFS[row.layoutOf]])),
});

// The momentary button of the chain of stick commands (the one that carries or can carry MULTI FUNCTION)
export const PRESET_BUTTONS = Object.freeze({ horus: 'SH', gx12: 'SH', pocket: 'SE', tx16smk3: 'SH', tx15: 'SF', t15: 'SF', boxer: 'SF' });

// Elements of the template a preset takes for itself: the OSD knob, where the template has it as knob or slider with a
// mix source (knobs.js KNOB_SOURCES). The pilot's assignment of it applies only to the Custom model.
export function presetKnobs(template) {
    const element = findElement(template, OSD_KNOB);
    return element && ['pot', 'slider'].includes(element.type) && (KNOB_SOURCES[template.edgetxBoard] || {})[OSD_KNOB] ? [OSD_KNOB] : [];
}

// --- helpers --------------------------------------------------------------------------------------

function error(code, text) {
    return { level: 'error', code, text };
}

// Checks that the value of every level, as INAV receives it in every ELRS mode on this channel,
// lies in a range that activates exactly the modes of that level, at least MIN_MARGIN_US away
// from the nearest edge where the active modes change. modeSets (optional): modes per level;
// without it every level counts as different. Neighbouring levels with the same modes form one
// run (e.g. CH5 of a 3-position ARM switch: ELRS sends Mid as 1000 us, inside the also mode-less
// Up range). Returns problems { level, mode, us, margin } (margin null = wrong range). minMargin: MIN_MARGIN_US, only
// the seven levels of the mode channel MODE_MIN_MARGIN_US.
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

// Unknown keys per block for the board. blocks: { <topKey>: [ [key, ...], ... ] }.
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

// --- the pilot's changes on a preset ----------------------------------------------------------------
// A preset stays a preset when the pilot changes a switch position: changes = cell values per switch and
// position as the overrides of the Custom model ({ sw: { pos: value } }, value null = free, js/radioWizardPanel.js),
// applied to the preset's channels, so it keeps its channel saving:
//   - a position the preset already uses: its lines get the new modes, on the channel they are on;
//   - a position without a line on a switch the preset uses: a new line on that switch's channel (on the mode channel at
//     its place in INAV's priority; on another channel together with a line for every line it can be on with, so the
//     modes add up, as the preset's own lines do: SB Up CRUISE x MULTI FUNCTION);
//   - a switch the preset does not use: a channel of its own, the next free one after the preset's (Servo Wizard
//     channels stay free), its positions as the levels;
//   - a navigation mode on another channel puts the mode channel on its ANGLE level, as the preset's own do (navLines);
//   - MULTI FUNCTION only while the radio sends ARM, as in the preset (multi());
//   - a position of the mode channel with NAV LAUNCH and a navigation mode is NAV LAUNCH before the launch and the navigation
//     mode after it (LEFT);
//   - every position with a navigation mode takes the tuning modes away, wherever the pilot put either (tuningOff()),
//     unless its switch has one in every position.
// The mode channel takes only modes INAV ranks against each other (MODE_RANK): one level is on at a time there, so any
// other mode would go off whenever a higher position wins. That, more levels than fit, a line of more than MAX_CONDITIONS
// conditions, or margins that do not hold are errors: the pilot continues as Custom model. The safety guards of the generator (CORE_ARM,
// CORE_RTH, LAUNCH_EXCLUSIVE, RTH_PRIORITY) check the changed preset as they check the preset; a change that breaks one
// is refused, never corrected.
// The core is no lock: ARM may move to another latching switch or button pair that no other channel of the
// preset uses (the ARM channel CH5 then takes that switch; ARM_CHANNEL when it is used), or to an element with steps
// (radioSetup.js armPlace() stepped: CH5 then only carries the arm lock, step: its name). On the way ARM may sit on no
// place or on two: the error ARM_COUNT, nothing is written, and the change is kept (radioWizardEdit.js presetEditVerdict()).
// RTH may move to another position of a switch on the mode channel (its line becomes the top one; RTH_CHANNEL elsewhere,
// NO_RTH without one: a preset is built around its RTH level, the pilot continues as Custom, where no RTH is a warning).

// INAV's priority of the modes a level of the mode channel may carry (navigation.c:6213-6285, maintenance-10.x: RTH, then
// MANUAL, then WP, POSHOLD, CRUISE, COURSE HOLD) with NAV LAUNCH between MANUAL and the navigation modes as on every
// preset (comment at the top). ANGLE and HORIZON below them, ACRO (no mode) at the bottom.
const MODE_RANK = Object.freeze({
    [BOX.NAV_RTH]: 8, [BOX.MANUAL]: 7, [BOX.NAV_LAUNCH]: 6, [BOX.NAV_WP]: 5, [BOX.NAV_POSHOLD]: 4, [BOX.NAV_CRUISE]: 3,
    [BOX.NAV_COURSE_HOLD]: 2, [BOX.ANGLE]: 1, [BOX.HORIZON]: 1,
});
export const isNavigation = (id) => { const m = modeById(id); return Boolean(m) && m.exclusive === 'nav' && id !== BOX.NAV_RTH; };
const isStabilisation = (id) => { const m = modeById(id); return Boolean(m) && m.exclusive === 'stab'; };
const modesKey = (modes) => [...new Set(modes)].sort((a, b) => a - b).join(',');
const uniqueModes = (modes) => [...new Set(modes)];
// A level of the mode channel with a navigation mode or NAV LAUNCH carries ANGLE, as every preset level does (LV_NAV)
const withAngle = (modes) => (modes.some((id) => isNavigation(id) || id === BOX.NAV_LAUNCH || id === BOX.NAV_RTH)
    && !modes.some(isStabilisation) ? uniqueModes([...modes, BOX.ANGLE]) : modes.slice());
// Lines of the mode channel for a position with these modes
function positionLines(position, modes) {
    const later = modes.filter(isNavigation);
    const make = (when, set) => ({ when: [position, ...when], set: withAngle(set), rth: false, fallback: false, origin: null });
    return modes.includes(BOX.NAV_LAUNCH) && later.length
        ? [make([LEFT], modes.filter((id) => id !== BOX.NAV_LAUNCH)), make([BEFORE], modes.filter((id) => !later.includes(id)))]
        : [make([], modes)];
}
// The lines of a channel ({ when, set } each) with the ones that keep AUTO TUNE, AUTO LEVEL TRIM and SERVO AUTOTRIM off while a
// navigation mode is on (isNavigation(): not RTH and not NAV ALTHOLD). holds: the positions with one; baseSet: the modes of the channel without a line. Per position a
// line without the tuning modes, and one with each of the channel's other modes that it must not take away; below the
// lines for a chosen tuning parameter.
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

// Number of ranges the levels give: one per run of neighbouring levels with the mode
function rangeCount(sets) {
    let count = 0;
    sets.forEach((set, i) => set.forEach((id) => { if (i === 0 || !sets[i - 1].includes(id)) count++; }));
    return count;
}

// The levels of an edited channel: those still used stay where they are; a new mode set takes the place of the level its
// line had, while that one is no longer used; any other goes where it gives the fewest ranges (ties: next to the level
// its line had, else at the top). Returns the channel with levels, lines (level indices) and base.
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
            const score = [rangeCount(sets), Math.abs(at - (near > 0 ? near : kept.length))];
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

// The preset's channel definitions with the pilot's changes. Returns { defs, cells, findings }: cells = the cells of the
// stage with the changes (resolveAssignment()); findings = errors of changes that do not fit (code PRESET_EDIT, i18n key
// auxiliaryRadioWizardPresetEdit_<reason>). A channel that keeps no mode at all is marked empty: it keeps its number,
// so the others stay where they are, and is not written.
// rth: the RTH position [sw, pos] when the changes moved it, else null (the profile's core). place: armPlace(), null while
// ARM sits on no place, on several or on one button of the preset's pair.
// knobArm: the ARM steps of the pilot's knobs and sliders (knobs.js knobArms()).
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
    // the positions with a navigation mode. A tuning mode the pilot put on the same one stays; a switch with one in every
    // position (SC of the GX12 in Flight & Navigation) is left out: with it a tuning mode of the pilot's could never come on
    const navigates = (sw, pos) => modesAt(cells, sw, pos).some(isNavigation);
    const holdsOf = () => Object.keys(cells).filter((sw) => !cells[sw].every((_, pos) => navigates(sw, pos)))
        .flatMap((sw) => cells[sw].map((_, pos) => [sw, pos]))
        .filter(([sw, pos]) => navigates(sw, pos) && !modesAt(cells, sw, pos).some((id) => TUNE_MODES.includes(id)));
    const listOf = (c) => c.lines.map((l) => ({ when: l.when.slice(), set: c.levels[l.level].modes.slice(), rth: l.rth, fallback: l.fallback, origin: l.level }));
    // a channel as defined, with the lines of tuningOff(), on the levels it has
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

    // ARM where the cells have it (armPlace()). Moved to another switch or pair: the ARM channel takes it, while no other
    // channel of the preset uses that switch; its ARM cells are no change for the loop below. No ARM, or ARM on more
    // than one place: the error ARM_COUNT; the ARM cells are left out, a pair that is none any more feeds nothing.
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
    // The buttons of the ARM pair carry nothing else: a mode on one of them would switch with every press of the pair
    const pair = armDef && armDef.pair ? armDef.pair : null;
    const onPair = changed.filter((c) => pair && pair.includes(c.sw) && !(c.pos === 1 && modesKey(c.now) === String(BOX.ARM)));
    if (onPair.length) {
        onPair.forEach(({ sw, pos }) => misfit('ARM_PAIR', `${label(sw, pos)}: ${pair.join(' + ')} arm and disarm together and carry no other mode`, [label(sw, pos), pair.join(' + ')]));
        return { defs: channelDefs, cells, findings, rth: null };
    }
    // RTH: on switches of the mode channel only; the RTH line (the top one) is that of the core's position while it keeps
    // RTH, else that of the first position with RTH (a second RTH position stays a line of its own, as before)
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
                    // the lines of the position anew, each on the level of the line it takes the place of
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
        // The new line at the bottom, and above every line it can be on with (not another position of the same switch, not a
        // line that takes the channel's modes away while a tuning parameter is chosen) a line with both
        const armed = now.includes(BOX.MULTI_FUNCTION) ? [ARMED] : [];
        const list = [{ when: [p, ...armed], set: now.slice(), rth: false, fallback: false, origin: null }];
        home.list.forEach((l) => {
            list.push(l);
            if (l.fallback || l.when.some((w) => isAt(w, sw)) || l.when.includes(CHOSEN)) return;
            list.push({ when: [...l.when, p, ...armed.filter((a) => !l.when.includes(a))], set: uniqueModes(l.set.concat(now)), rth: false, fallback: false, origin: null });
        });
        home.list = list;
    });

    // A switch the preset does not use carries only the pilot's changes: the stage's proposals on its other positions were
    // never in the preset's file (e.g. OSD ALT 1 / 2 on the Horus SC in Flight & Navigation, where the OSD layouts sit on
    // the knob S1), and taking them now would give such a mode a second range on another channel.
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

    // A switch the preset does not use: its own channel, in inventory order; a switch with up to three positions as the
    // mix source itself (as ARM), one with more or with a tuning mode (tuningOff()) as a line per position (constant values,
    // exact in every ELRS mode)
    // ARM on a multi-position switch goes through the ARM channel, its position is free here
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
        // the line that carries RTH is the RTH line (the top one), wherever the pilot put RTH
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

// --- modes the FC does not offer --------------------------------------------------------------------
// With "Permanently enable Launch Mode for Fixed Wing" an airplane has no NAV LAUNCH box, with "Continuously trim servos
// on Fixed Wing" no SERVO AUTOTRIM box (inav fc_msp_box.c:286-293, maintenance-10.x: FEATURE_FW_LAUNCH, FEATURE_FW_AUTOTRIM).
const FEATURE_MODES = Object.freeze([BOX.NAV_LAUNCH, BOX.SERVO_AUTOTRIM]);

// Those of them the FC leaves out. knownIds: the box permanent ids it offers (FC.AUX_CONFIG_IDS), null / empty = not
// known (nothing left out).
export function modesNotOffered(knownIds) {
    return knownIds && knownIds.length ? FEATURE_MODES.filter((id) => !knownIds.includes(id)) : [];
}

// knownIds first, then the boxes an FC offers with every other choice of the two settings: what a radio on the card may
// have been written for (tabs/auxiliary.js, Load from Radio)
export function offeredVariants(knownIds) {
    const now = modesNotOffered(knownIds).join();
    return [knownIds, ...[[], ...FEATURE_MODES.map((id) => [id]), FEATURE_MODES].filter((ids) => ids.join() !== now)
        .map((ids) => MODES.map((m) => m.id).filter((id) => !ids.includes(id)))];
}

// A cell value without these modes, null when nothing is left
export function cellWithout(value, ids) {
    const modes = cellModes(value);
    const kept = modes.filter((id) => !ids.includes(id));
    if (kept.length === modes.length) return value;
    return kept.length > 1 ? kept : (kept.length ? kept[0] : null);
}

// The preset (applyPresetChanges() result) without the modes in ids: a position that carried nothing else is free, its
// lines go. The levels stay where they are, also one no line takes any more (without announcement): every other position
// keeps its channel value and its range, so a radio written before the setting was changed on the FC still fits.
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
                // INAV's order by what is left on the levels (LAUNCH with HORIZON is HORIZON, below POSHOLD)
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

// --- generator ------------------------------------------------------------------------------------

// generatePresetModel({ template, preset, reservedChannels?, modelName?, voice?, rcmap?, existingFiles? })
//   template:         TEMPLATES entry with PRESET_DEFS
//   preset:           'maidenTuning' | 'flightNav'
//   reservedChannels: the RC channels something else uses (reserved.js); those of a hard user are never used, the soft
//                     ones do not count here. CH1-4 are ignored
//                     (sticks); CH5-6 reserved = error (fixed core); the others from CH7 on.
//   modelName:        header name (craft name), default 'INAV'
//   voice:            id of the voice (voices.js) that announces the flight modes, false = no announcements
//   rcmap:            INAV stick order (default 'AETR')
//   existingFiles:    file names already in MODELS/ (for the path)
//   knobs:            assigned knobs and sliders (knobs.js planKnobs().mixes), on channels the preset
//                     does not use
//   knobArm:          the ARM steps of the assigned knobs and sliders (knobs.js knobArms())
//   knownIds:         the box permanent ids the FC offers, null = not known (modesNotOffered())
//   definitions:      for tests only, defaults to PRESET_DEFS
//   board:            radio board the file is for (edgetxModel.js modelBoard()), default the template's
//   arming:           how the FC arms, for the stick commands of the button chain: { airplane (platform_type
//                     AIRPLANE), motorStop (motorstop_on_low), autoArm (fixed_wing_auto_arm) }, null = not read.
//                     Unread, or all three on (INAV then arms from the throttle alone, rc_controls.c:217-222): no
//                     override line in the file.
// Returns { yaml, path, name, modeRanges, channels, tuning, chain, findings }. With an error finding yaml is null
// and modeRanges is empty: nothing may be written. modeRanges have the entry shape of
// buildModeRanges().ranges ({ id, auxChannelIndex, range: { start, end }, channel, sw, ... }), so
// toFcModeRanges() and the apply path take them as they are. tuning: { selectChannel, valueChannel } of Adj P / Adj V
// (the FC's adjustment ranges, adjustments.js), null without. chain: { button, commands } (commands: false = the
// stick commands are left out), null without. A template of an Ethos row (template.ethos) has no yaml, path, name and chain;
// its channels have base, the level without any line on, for ethosModel.js.
export function generatePresetModel({
    template, preset, reservedChannels = [], modelName = DEFAULT_MODEL_NAME, voice = false, rcmap = DEFAULT_RCMAP,
    existingFiles = [], knobs = [], definitions = PRESET_DEFS, board: radioBoard = null, arming = null, changes = {}, knownIds = null, knobArm = [],
} = {}) {
    const findings = [];
    const fail = () => ({ yaml: null, path: null, name: null, modeRanges: [], channels: [], tuning: null, chain: null, findings });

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
    // The pilot's changes on the preset (applyPresetChanges()); without them the preset as defined
    const edited = applyPresetChanges({ template, profile, stage, channelDefs: presetDefs, changes: changes || {}, knobArm });
    findings.push(...edited.findings);
    if (findings.some((f) => f.level === 'error')) return fail();
    const missing = modesNotOffered(knownIds);
    const { defs: channelDefs, cells } = missing.length ? withoutModes(edited, missing) : edited;
    const rthCore = profile.core.RTH;

    // --- channel allocation ---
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

    // --- levels, weights, ranges ---
    let rthCondition;
    try {
        const rthAt = edited.rth || [rthCore.sw, rthCore.pos];
        rthCondition = edgetxSwitchPosition(template, rthAt[0], rthAt[1]);
    } catch (e) {
        findings.push(error('UNKNOWN_SWITCH', e.message));
        return fail();
    }
    const channels = [];
    // A condition: a switch position of the template, or a name the generator gives a logical switch itself (ARMED ..)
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
                // ARM on two push buttons (ARM_PAIRS): MAX at the disarm value, ARM only while the lock says armed. The
                // exception to "ARM never on a button" holds only for two different, verified push buttons.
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
                // No such knob: the channel stays out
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
        // Seven levels only on the mode channel CH6, with 25 us to the edges (MODE_LEVELS_7)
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

    // Safety guards on the definitions: ARM alone on CH5; RTH only on the mode channel CH6, always with ANGLE, never with
    // MANUAL; NAV LAUNCH only on CH6 and never on a level with RTH or MANUAL (on another channel it would be on together
    // with the RTH or MANUAL level of CH6); RTH as last (highest) line on its channel.
    const byChannel = new Map(channels.map((c) => [c.channel, c]));
    const arm = byChannel.get(FIRST_AUX_CHANNEL);
    // ... on a latching switch, a button pair or an element with steps (a pilot's change may move it, applyPresetChanges()),
    // and on no other channel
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
    // ... and below MANUAL: every line to a MANUAL level comes after every line to a LAUNCH level
    const lineIndex = (c, id) => c.lines.map((l, i) => (c.levels[l.level].modes.includes(id) ? i : -1)).filter((i) => i >= 0);
    // MANUAL on another channel would be on together with the LAUNCH level of CH6 (a changed preset, applyPresetChanges())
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
        const ids = [];
        c.levels.forEach((l) => l.modes.forEach((id) => { if (!ids.includes(id)) ids.push(id); }));
        ids.forEach((id) => {
            let p = 0;
            while (p < c.levels.length) {
                if (!c.levels[p].modes.includes(id)) { p++; continue; }
                let q = p;
                while (q + 1 < c.levels.length && c.levels[q + 1].modes.includes(id)) q++;
                modeRanges.push({
                    id, auxChannelIndex: c.channel - FIRST_AUX_CHANNEL, range: { start: c.edges[p], end: c.edges[q + 1] },
                    channel: c.channel, sw: c.name, role: c.role, fromLevel: p, toLevel: q,
                });
                p = q + 1;
            }
        });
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
    const incomplete = () => ({ yaml: null, path: null, name: null, modeRanges: [], channels: summary(), tuning: null, chain: null, findings });
    // Without one place for ARM there is no arm lock to build the rest on
    if (!edited.place) return incomplete();
    // Announcements the voices have no file for
    const noFile = () => {
        // Modes that are never part of an announced level (ARM is not announced on purpose: the
        // radio cannot know whether INAV accepted the arming; the arm lock of edgetxBasics.js does not either).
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
        // No EdgeTX file: ethosModel.js makes the model of these channels, without the button chain
        if (voice) noFile();
        const channelOf = (role) => (channels.find((c) => c.role === role) || {}).channel || null;
        const [selectChannel, valueChannel] = [channelOf('ADJP'), channelOf('ADJV')];
        return { ...incomplete(), modeRanges, tuning: selectChannel && valueChannel ? { selectChannel, valueChannel } : null };
    }

    // --- model text ---
    const mixes = [];
    const limits = [];
    const logical = [];
    const functions = [];
    // One logical switch per pair: lines that share a pair (MULTI FUNCTION while armed) share it
    const pairs = new Map();
    const andSwitch = (a, b) => {
        if (!pairs.has(`${a},${b}`)) {
            logical.push([['func', 'FUNC_AND'], ['def', `"${a},${b}"`]]);
            pairs.set(`${a},${b}`, `L${logical.length}`);
        }
        return pairs.get(`${a},${b}`);
    };
    // Logical switches the generator names itself ('@armed' ...): written as their name first, replaced by "L<n>" once
    // they all exist (resolve() below), so a line can name one that is made later.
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
            // the knob cut into equal steps; the switch of the top step is "tuning" (S1 at the top = OSD ALT 3, IFWG Pro)
            const thresholds = stepThresholds(c.levels.length);
            c.lines = thresholds.map((t, k) => {
                const on = addLogical([['func', 'FUNC_VPOS'], ['def', `"${c.knob},${t}"`]]);
                return { when: [on], level: k + 1, rth: false, conditions: [on] };
            });
            tokens.set('top', c.lines[c.lines.length - 1].conditions[0]);
        } else if (c.tuning === 'select') {
            // level k while the parameter variable is above k - 1 (the last true line wins); level 1 = "chosen"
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
    // Mix lines and channel names stay in channel order, the lines of a channel together.
    knobs.forEach((knob) => {
        const place = (list, channelOf) => { const i = list.findIndex((e) => channelOf(e) >= knob.channel); return i < 0 ? list.length : i; };
        mixes.splice(place(mixes, (m) => m[0][1] + 1), 0, ...knobMixes(knob, (entry) => `L${logical.push(entry)}`));
        limits.splice(place(limits, (l) => l[0] + 1), 0, [knob.channel - 1, knob.name]);
    });

    // "This channel is between these two range edges" of the announcements, for the basic functions (EdgeTX holds 64 logical
    // switches): `<channel>,<start>,<end>` -> logical switch
    const windows = new Map();
    if (voice) {
        // RTH is a level of CH6 with its own announcement (navrth), so CH6 is not muted while RTH is on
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
                    // the knob's own step switches: level p from line p - 1 on, up to line q (fewer logical switches)
                    const on = p > 0 ? c.lines[p - 1].conditions[0] : null;
                    const off = q < top ? c.lines[q].conditions[0] : null;
                    return on && off ? andSwitch(on, `!${off}`) : on || `!${off}`;
                }
                const lo = p > 0 ? threshold(c.weights, p - 1) : null;
                const hi = q < top ? threshold(c.weights, q) : null;
                if (lo === null) return ls('FUNC_VNEG', hi);
                if (hi === null) return ls('FUNC_VPOS', lo);
                // the run at the end of the channel next to this one, if it has a switch, is its other border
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

    // Basic functions (edgetxBasics.js): arm lock, timer, trims only in MANUAL, switch warning. Their logical switches
    // come after all others, so the numbers above stay as they were.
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
        // the memory of LEFT, behind "in flight": it sees its result of the same pass
        const lefts = new Set(channels.flatMap((c) => c.lines.flatMap((l) => l.conditions)).filter((w) => w.startsWith(LEFT)));
        const inFlight = lefts.size ? extra.inFlight() : null;
        lefts.forEach((w) => {
            const left = `L${logical.length + 1}`;
            tokens.set(w.slice(1), addLogical([['func', 'FUNC_OR'], ['def', `"!${w.slice(LEFT.length)},${left}"`], ['andsw', `"${inFlight}"`]]));
        });
    }
    if (extra.tuning) tokens.set('tuning', extra.tuning);

    // Button chain and in-flight tuning (IFWG stage 2): logical switches and special functions behind the basic ones
    const chain = extra.lock ? buttonChain({
        template, button: PRESET_BUTTONS[template.id], lock: extra.lock, armed: extra.armed, sticks, arming, logical, functions, findings,
    }) : null;
    let gvars = [];
    if (tuning) {
        // Parameter choice: the throttle trim counts the variable up / down while tuning (S1 at the top, MANUAL not
        // flying: edgetxBasics.js); outside it is held at "none". IncDec steps once per press (rising edge of its
        // switch) and stays inside min / max (functions.cpp:291-301); the variable is that of flight mode 0 in every
        // flight mode (the file sets none of its own, sdcard_yaml.cpp:362-369, gvars.cpp:27-38).
        [[TRIM_SWITCHES.selectUp, 1], [TRIM_SWITCHES.selectDown, -1]].forEach(([trim, step]) => {
            functions.push([['swtch', `"${andSwitch('@tuning', trim)}"`], ['func', 'ADJUST_GVAR'], ['def', `"${TUNING_GVAR},IncDec,${step},1"`]]);
        });
        functions.push([['swtch', '"!@tuning"'], ['func', 'ADJUST_GVAR'], ['def', `"${TUNING_GVAR},Cst,0,1"`]]);
        // min / max stored as offsets from -1024 / +1024 (myeeprom.h:67-70); popup shows the number on a change
        gvars = [[TUNING_GVAR, [['name', '"Par"'], ['min', 1024 + 0], ['max', 1024 - (MAX_LEVELS - 1)], ['popup', 1]]]];
    }

    // Every name of the generator replaced by its logical switch; one that does not exist is an error of the definitions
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

    // Top-level order of the schema: header, timers, mixData, limitData, logicalSw, customFn, flightModeData,
    // switchWarning, gvars, customSwitches, cfsGroupOn (struct_ModelData x10:896-934, gx12, 128x64 and the beta boards
    // the same)
    const text = ['header:', `${INDENT}name: "${name}"`, ...timersLines(extra.timers), 'mixData:'];
    mixes.forEach((m) => { text.push(' -', ...m.map(([k, v]) => `${INDENT}${k}: ${v}`)); });
    text.push('limitData:');
    limitEntries.forEach(([idx, kv]) => { text.push(`${INDENT}${idx}:`, ...kv.map(([k, v]) => `${INDENT}${INDENT}${k}: ${v}`)); });
    const indexMap = (key, entries) => {
        if (!entries.length) return;
        text.push(`${key}:`);
        entries.forEach((kv, i) => { text.push(`${INDENT}${i}:`, ...kv.map(([k, v]) => `${INDENT}${INDENT}${k}: ${v}`)); });
    };
    indexMap('logicalSw', logical);
    indexMap('customFn', functions);
    text.push(...flightModeLines(extra.flightModes), ...switchWarningLines(extra.switchWarning));
    if (gvars.length) {
        text.push('gvars:');
        gvars.forEach(([i, kv]) => text.push(`${INDENT}${i}:`, ...kv.map(([k, v]) => `${INDENT}${INDENT}${k}: ${v}`)));
    }
    text.push(...customSwitchesLines(boardDef));

    findings.push({ level: 'warn', code: 'MODULE_NOT_SET', text: 'No RF module settings in the file: the model transmits nothing until the module is set up (copy it from an existing model or set it on the radio)' });

    let path = null;
    try {
        path = nextModelPath(board, existingFiles);
    } catch (e) {
        findings.push(error('NO_FREE_SLOT', e.message));
    }

    if (findings.some((f) => f.level === 'error')) return incomplete();
    return { yaml: text.join(EOL) + EOL, path, name, modeRanges, channels: summary(), tuning, chain, findings };
}

// --- button chain of stick commands -----------------------------------------------------------------------
// The momentary button, released after holding it (IFWG Std L35-L42, Pro L49-L56, rebuilt):
//   up to 1.5 s  reset timer 1 (the flight timer)
//   1.5-3.0 s    INAV OSD menu: throttle centre, yaw left, pitch up (cms.c:1069-1071, 1541-1543), override 0.5 s
//   3.0-4.5 s    save settings: THR_LO YAW_LO PIT_LO ROL_HI (rc_controls.c:339-341), override 1.0 s
//   4.5-6.0 s    load the waypoint mission: THR_LO YAW_CE PIT_HI ROL_HI (rc_controls.c:277), override 1.0 s
//   longer       nothing
// A tone at 1.5, 3.0 and 4.5 s says which one the release would run, one at 6.0 s that none would. INAV takes a stick
// command once it stood 20 runs (>= 400 ms, rc_controls.c:190-376) and only disarmed; the override replaces the
// stick channels before the limits, so INAV gets 988 / 1500 / 2012 us (mixer.cpp:267-274, functions.cpp:172-204).
//
// Safety: the chain only works while the radio does NOT send ARM, the ARM switch is off, the throttle stick is down
// (raw, < -98 %) and no re-arm window is open after a disarm in flight (edgetxBasics.js fell). Each override sits on
//   ovr = AND(act, safe)    act = EDGE of the release, AND switch safe, duration 0.5 / 1.0 s
// so it ends in the very pass in which one of these conditions goes away (the duration of act alone would outlast an
// AND switch, switches.cpp:624-659). The ARM switch in its ARM position already implies not armed; "!armed" stays as a
// second line of defence. EDGE (yaml_datastructs_funcs.cpp:2238-2253, switches.cpp:1084-1106), ticks of 0.1 s:
// "<sw>,t1,t2" true for one tick on release after more than t1 and at most t2 ticks; "<sw>,t1,<" true for one tick
// while held when the time reaches t1. A button held since power on counts as well: the safety conditions still apply.
// When INAV arms from the throttle alone (fixed-wing auto arm) or that is not known, no override is written at all.
export const CHAIN_TICKS = Object.freeze([15, 30, 45, 60]);
// INAV stick command per release window, value in % per stick (INAV letters: A roll, E pitch, T throttle, R yaw)
export const CHAIN_COMMANDS = Object.freeze([
    Object.freeze({ key: 'osdMenu', sticks: Object.freeze({ A: 0, E: 100, T: 0, R: -100 }), ticks: 5, tone: 'Bp1' }),
    Object.freeze({ key: 'save', sticks: Object.freeze({ A: 100, E: -100, T: -100, R: -100 }), ticks: 10, tone: 'Bp2' }),
    Object.freeze({ key: 'loadMission', sticks: Object.freeze({ A: 100, E: 100, T: -100, R: 0 }), ticks: 10, tone: 'Bp3' }),
]);
const CHAIN_END_TONE = 'Wrn1';
const TRIM_SWITCHES = Object.freeze({ selectUp: 'TrimThrUp', selectDown: 'TrimThrDown', valueUp: 'TrimRudRight', valueDown: 'TrimRudLeft' });
// Global variable of the parameter choice, 0-based (GV1)
export const TUNING_GVAR = 0;

// Whether the stick commands may be written: { allowed, finding }
export function chainCommandsAllowed(arming) {
    if (!arming) {
        return { allowed: false, finding: { level: 'warn', code: 'CHAIN_ARMING_UNREAD', text: 'Platform, motor stop and fixed-wing auto arm of the flight controller are not read: the button chain gets no stick commands', i18n: { key: 'auxiliaryRadioWizardChain_ARMING_UNREAD' } } };
    }
    if (arming.airplane && arming.motorStop && arming.autoArm) {
        return { allowed: false, finding: { level: 'warn', code: 'CHAIN_AUTO_ARM', text: 'fixed_wing_auto_arm is on: INAV arms as soon as the throttle leaves the bottom, so the arm lock of the radio has no effect, and the button chain gets no stick commands', i18n: { key: 'auxiliaryRadioWizardChain_AUTO_ARM' } } };
    }
    return { allowed: true, finding: null };
}

// arming for generatePresetModel() from the FC's settings as read (MSPV2_SETTING): platform_type by name, motorstop_on_low
// and fixed_wing_auto_arm as numbers; null for each that is not read gives null (not read). INAV arms from the throttle
// when AIRPLANE, motorstop_on_low and fixed_wing_auto_arm are all on (rc_controls.c:217). platform_type and
// motorstop_on_low belong to a mixer profile and only the active one is read, while the other profile can be switched
// to: with fixed_wing_auto_arm on, both count as on, whatever the active profile says.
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
