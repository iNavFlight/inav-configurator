'use strict';

// Default proposals per transmitter. NOT part of the hardware template.
// core: the PROPOSAL of places that never move between stages (only filled in, the pilot may change every
//   cell, js/radioWizardPanel.js; the checks follow ARM / RTH wherever they are) - ARM (one position of a latching switch, or with
//   pair: [a, b] the pressed position of two push buttons pressed together, a toggle kept by the arm lock; sw / pos
//   name the first of them),
//   RTH (one position) and the 3-position stabilisation switch Up ANGLE / Mid ACRO / Down MANUAL.
//   pos = index into the template's positions (0 = first).
// stages: cells on top of the core. Per switch an array with one cell per position;
//   a cell is null (free), a BOX permanent id, ACRO, or an array of ids (several modes active at
//   that position). A stage only fills free cells, it never overwrites a core cell.
//   The pilot does not choose a stage: a Custom model is the core ('none') plus his own cells, the
//   presets rest on 'proving' and 'mission' (presets.js PRESET_STAGE); in a Custom model only switches
//   with a mode get a channel (radioSetup.js channelMap). The other proposals stay as candidates
//   for presets of further transmitters.
// Everything here is a PROPOSAL; the user can override every cell (see radioSetup.js).

import { BOX, ACRO } from './modes.js';

export const STAGES = Object.freeze(['none', 'proving', 'mission']);

// The stabilisation switch: Up ANGLE / Mid ACRO / Down MANUAL
export const STAB_MODES = Object.freeze([BOX.ANGLE, ACRO, BOX.MANUAL]);

// Every built-in profile is frozen; the map also takes those of the pilot's own radios (customRadios.js).
export const PROFILES = {
    horus: Object.freeze({
        core: Object.freeze({
            ARM: Object.freeze({ sw: 'SF', pos: 1 }),   // 2-pos, Down = armed
            RTH: Object.freeze({ sw: 'SD', pos: 2 }),   // 3-pos, Down = RTH
            STAB: Object.freeze({ sw: 'SA', modes: STAB_MODES }),
        }),
        stages: Object.freeze({
            none: Object.freeze({}),
            proving: Object.freeze({
                SC: [BOX.AUTO_LEVEL_TRIM, null, BOX.AUTO_TUNE],
                SD: [BOX.NAV_POSHOLD, null, null],
                SE: [BOX.NAV_LAUNCH, null, null],
                SG: [BOX.SERVO_AUTOTRIM, null, null],
            }),
            mission: Object.freeze({
                SB: [BOX.NAV_CRUISE, null, BOX.NAV_WP],
                SD: [BOX.NAV_POSHOLD, null, null],
                SC: [BOX.OSD_ALT_1, null, BOX.OSD_ALT_2],
                SE: [BOX.NAV_LAUNCH, null, null],
                SH: [null, BOX.MULTI_FUNCTION],
            }),
        }),
        explain: 'Plenty of switches: every function gets its own place. SF Arm, SA stabilisation, SD RTH are the fixed core; the rest follows the stage.',
    }),
    gx12: Object.freeze({
        core: Object.freeze({
            // ARM on the push buttons SA + SG pressed together: a toggle the arm lock keeps
            // (edgetxBasics.js "ARM on a pair of push buttons"); both pressed positions carry ARM, CH5 is the lock's.
            ARM: Object.freeze({ sw: 'SA', pos: 1, pair: Object.freeze(['SA', 'SG']) }),
            RTH: Object.freeze({ sw: 'SE', pos: 2 }),
            STAB: Object.freeze({ sw: 'SB', modes: STAB_MODES }),
        }),
        stages: Object.freeze({
            none: Object.freeze({}),
            proving: Object.freeze({
                SC: [BOX.NAV_POSHOLD, null, BOX.AUTO_TUNE],
                SE: [BOX.NAV_LAUNCH, null, null],
                SF: [null, null, BOX.AUTO_LEVEL_TRIM],
            }),
            mission: Object.freeze({
                SC: [BOX.NAV_CRUISE, BOX.NAV_POSHOLD, BOX.NAV_WP],
                SE: [BOX.NAV_LAUNCH, null, null],
                SH: [null, BOX.MULTI_FUNCTION],
                // SD, not SG: SA + SG pressed together arm (core)
                SD: [null, BOX.MISSION_CHANGE],
                GR1: [BOX.OSD_ALT_1, BOX.OSD_ALT_2, BOX.OSD_ALT_3, null, null, null],
            }),
        }),
        explain: 'Only four latching switches (SB, SC, SE, SF), the four buttons cannot hold a state. So: SA + SG pressed together arm and disarm (the radio keeps the state), SB stabilisation, SE RTH (+ Launch on the other end), SC carries three navigation modes, or Poshold and Auto Tune with Auto Level Trim on SF. Buttons SH/SD take pulse functions. The six front buttons (group GR1) switch the OSD layouts.',
    }),
    // Core SA / SB / SC Down; SD and SC Up free for the stages, SE MULTI FUNCTION.
    pocket: Object.freeze({
        core: Object.freeze({
            ARM: Object.freeze({ sw: 'SA', pos: 1 }),   // 2-pos, Down = armed
            RTH: Object.freeze({ sw: 'SC', pos: 2 }),   // 3-pos, Down = RTH
            STAB: Object.freeze({ sw: 'SB', modes: STAB_MODES }),
        }),
        stages: Object.freeze({
            none: Object.freeze({}),
            proving: Object.freeze({
                SC: [[BOX.NAV_LAUNCH, BOX.NAV_POSHOLD], null, null],     // launch, then hold (presets.js LEFT)
                SD: [null, BOX.AUTO_TUNE],
                SE: [null, BOX.MULTI_FUNCTION],
            }),
            mission: Object.freeze({
                SC: [BOX.NAV_POSHOLD, null, null],
                SD: [null, BOX.NAV_LAUNCH],
                SE: [null, BOX.MULTI_FUNCTION],
            }),
        }),
        explain: 'Five switches: SA Arm, SB stabilisation, SC Down RTH are the fixed core. SC Up and SD follow the stage (Launch, Auto Tune, Poshold), the push button SE takes MULTI FUNCTION.',
    }),

    // --- Beta transmitters: the core is one line each.
    // TX16S Mark III as the Horus (pilots coming from the Mark II find everything where it was); the six
    // function buttons stay free for the pilot.
    tx16smk3: Object.freeze({
        core: Object.freeze({
            ARM: Object.freeze({ sw: 'SF', pos: 1 }),   // 2-pos, Down = armed
            RTH: Object.freeze({ sw: 'SD', pos: 2 }),   // 3-pos, Down = RTH
            STAB: Object.freeze({ sw: 'SA', modes: STAB_MODES }),
        }),
        stages: Object.freeze({
            none: Object.freeze({}),
            proving: Object.freeze({
                SC: [BOX.AUTO_LEVEL_TRIM, null, BOX.AUTO_TUNE],
                SD: [BOX.NAV_POSHOLD, null, null],
                SE: [BOX.NAV_LAUNCH, null, null],
                SG: [BOX.SERVO_AUTOTRIM, null, null],
            }),
            mission: Object.freeze({
                SB: [BOX.NAV_CRUISE, null, BOX.NAV_WP],
                SD: [BOX.NAV_POSHOLD, null, null],
                SC: [BOX.OSD_ALT_1, null, BOX.OSD_ALT_2],
                SE: [BOX.NAV_LAUNCH, null, null],
                SH: [null, BOX.MULTI_FUNCTION],
            }),
        }),
        explain: 'Laid out as the Horus / TX16S Mark II: SF Arm, SA stabilisation, SD RTH are the fixed core; the rest follows the stage. The six function buttons are free.',
    }),
    // TX15: outer left SA stabilisation, inner left SB arms (Down only), outer right SD Down RTH; ARM on the
    // left as on the Horus, not on the shoulder buttons. As the GX12: SC carries the navigation modes or Poshold and
    // Auto Tune, the RTH switch's Up launches, the buttons take MULTI FUNCTION / MISSION CHANGE, the
    // function buttons the OSD layouts.
    tx15: Object.freeze({
        core: Object.freeze({
            ARM: Object.freeze({ sw: 'SB', pos: 2 }),   // 3-pos: only Down arms
            RTH: Object.freeze({ sw: 'SD', pos: 2 }),
            STAB: Object.freeze({ sw: 'SA', modes: STAB_MODES }),
        }),
        stages: Object.freeze({
            none: Object.freeze({}),
            proving: Object.freeze({
                SC: [BOX.NAV_POSHOLD, null, BOX.AUTO_TUNE],
                SD: [BOX.NAV_LAUNCH, null, null],
                SE: [null, BOX.AUTO_LEVEL_TRIM],
            }),
            mission: Object.freeze({
                SC: [BOX.NAV_CRUISE, BOX.NAV_POSHOLD, BOX.NAV_WP],
                SD: [BOX.NAV_LAUNCH, null, null],
                SF: [null, BOX.MULTI_FUNCTION],
                SE: [null, BOX.MISSION_CHANGE],
                GR1: [BOX.OSD_ALT_1, BOX.OSD_ALT_2, BOX.OSD_ALT_3, null, null, null],
            }),
        }),
        explain: 'SA stabilisation, SB Down Arm, SD Down RTH are the fixed core. SC carries three navigation modes, or Poshold and Auto Tune, SD Up launches. The momentary SF takes MULTI FUNCTION, the latching SE MISSION CHANGE or Auto Level Trim, the front buttons 1-3 the OSD layouts.',
    }),
    // Jumper T15 / Pro / H7: the TX15 layout on the same places, by the T15's names (outer left SA, inner left SC,
    // inner right SD, outer right SB; drawings/t15.js).
    t15: Object.freeze({
        core: Object.freeze({
            ARM: Object.freeze({ sw: 'SC', pos: 2 }),   // 3-pos: only Down arms
            RTH: Object.freeze({ sw: 'SB', pos: 2 }),
            STAB: Object.freeze({ sw: 'SA', modes: STAB_MODES }),
        }),
        stages: Object.freeze({
            none: Object.freeze({}),
            proving: Object.freeze({
                SD: [BOX.NAV_POSHOLD, null, BOX.AUTO_TUNE],
                SB: [BOX.NAV_LAUNCH, null, null],
                SE: [null, BOX.AUTO_LEVEL_TRIM],
            }),
            mission: Object.freeze({
                SD: [BOX.NAV_CRUISE, BOX.NAV_POSHOLD, BOX.NAV_WP],
                SB: [BOX.NAV_LAUNCH, null, null],
                SF: [null, BOX.MULTI_FUNCTION],
                SE: [null, BOX.MISSION_CHANGE],
                GR1: [BOX.OSD_ALT_1, BOX.OSD_ALT_2, BOX.OSD_ALT_3, null, null, null],
            }),
        }),
        explain: 'SA stabilisation, SC Down Arm, SB Down RTH are the fixed core. SD carries three navigation modes, or Poshold and Auto Tune, SB Up launches. The momentary SF takes MULTI FUNCTION, the latching SE MISSION CHANGE or Auto Level Trim, the front buttons 1-3 the OSD layouts.',
    }),
    // Boxer as the Pocket (same names on the same places); the push button is SF here, SE latches.
    boxer: Object.freeze({
        core: Object.freeze({
            ARM: Object.freeze({ sw: 'SA', pos: 1 }),   // 2-pos, Down = armed
            RTH: Object.freeze({ sw: 'SC', pos: 2 }),   // 3-pos, Down = RTH
            STAB: Object.freeze({ sw: 'SB', modes: STAB_MODES }),
        }),
        stages: Object.freeze({
            none: Object.freeze({}),
            proving: Object.freeze({
                SC: [[BOX.NAV_LAUNCH, BOX.NAV_POSHOLD], null, null],     // launch, then hold (presets.js LEFT)
                SD: [null, BOX.AUTO_TUNE],
                SF: [null, BOX.MULTI_FUNCTION],
            }),
            mission: Object.freeze({
                SC: [BOX.NAV_POSHOLD, null, null],
                SD: [null, BOX.NAV_LAUNCH],
                SF: [null, BOX.MULTI_FUNCTION],
            }),
        }),
        explain: 'As the Pocket: SA Arm, SB stabilisation, SC Down RTH are the fixed core. SC Up and SD follow the stage (Launch, Auto Tune, Poshold), the push button SF takes MULTI FUNCTION. SE and the six buttons are free.',
    }),
};

// --- platform of the flight controller ----------------------------------------------------------------------------
// The proposals above are made for fixed wings. Multirotors, tricopters and the other platforms get the same switches
// with the modes their FC offers; the presets stay fixed-wing only (js/radioWizardPanel.js presetsOffered()).
// Platform keys from FC.MIXER_CONFIG.platformType (js/model.js PLATFORM): 0 MULTIROTOR, 1 AIRPLANE, 2 HELICOPTER,
// 3 TRICOPTER, 4 ROVER, 5 BOAT.
export const WIZARD_PLATFORMS = Object.freeze({ airplane: 'airplane', multirotor: 'multirotor', other: 'other' });

export function wizardPlatform(platformType) {
    if (!Number.isInteger(platformType)) return null;
    if (platformType === 1) return WIZARD_PLATFORMS.airplane;
    if (platformType === 0 || platformType === 3) return WIZARD_PLATFORMS.multirotor;
    return WIZARD_PLATFORMS.other;
}

// The profile the presets of a template rest on: its own, or that of the template whose layout it has (rowTemplates.js)
export function presetProfile(id) {
    return PROFILES[id] && (PROFILES[id].presets || PROFILES[id]);
}

// Stabilisation switch Up / Mid / Down of a multirotor: ANGLE, HORIZON, ACRO. inav src/main/fc/fc_msp_box.c
// (maintenance-10.x): ANGLE and HORIZON only with an accelerometer (:205-209), MANUAL only on AIRPLANE, ROVER and BOAT
// (:281-284), so a multirotor never gets MANUAL. ACRO is no box (always there).
const MR_STAB_MODES = Object.freeze([BOX.ANGLE, BOX.HORIZON, ACRO]);

// The proposal of a profile for the FC's platform. platform: wizardPlatform(); knownIds: the box permanent ids the FC
// offers (FC.AUX_CONFIG_IDS), null = not known (nothing left out). airplane or unknown platform: the profile itself.
// multirotor: stabilisation ANGLE / HORIZON / ACRO; other platforms (rover, boat): the fixed-wing modes. In both a mode the
// FC does not offer leaves its position free, and without NAV RTH (no GPS, fc_msp_box.c:245-248) the RTH proposal is left
// out (core.RTH null). ARM is always offered (fc_msp_box.c:201). Stages are the fixed-wing ones, only the presets use them.
export function platformProfile(profile, platform, knownIds = null) {
    if (!profile || !platform || platform === WIZARD_PLATFORMS.airplane) return profile;
    const known = Array.isArray(knownIds) ? new Set(knownIds) : null;
    const offered = (value) => (value === ACRO || value === null || !known || known.has(value) ? value : null);
    const modes = platform === WIZARD_PLATFORMS.multirotor ? MR_STAB_MODES : profile.core.STAB.modes;
    return Object.freeze({
        ...profile,
        core: Object.freeze({
            ARM: profile.core.ARM,
            RTH: !known || known.has(BOX.NAV_RTH) ? profile.core.RTH : null,
            STAB: Object.freeze({ sw: profile.core.STAB.sw, modes: Object.freeze(modes.map(offered)) }),
        }),
        platform,
    });
}
