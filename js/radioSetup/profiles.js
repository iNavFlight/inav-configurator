'use strict';

// The modes proposed per transmitter; the pilot can change every cell.
//   core    places that never move between stages. ARM with pair: two push buttons pressed together, a toggle the arm lock
//           keeps.
//   stages  cells on top of the core: null = free, a box id, ACRO, or several ids. A Custom model starts from 'none', the
//           presets rest on 'proving' and 'mission'.

import { BOX, ACRO } from './modes.js';

export const STAGES = Object.freeze(['none', 'proving', 'mission']);

// The stabilisation switch: Up ANGLE / Mid ACRO / Down MANUAL
export const STAB_MODES = Object.freeze([BOX.ANGLE, ACRO, BOX.MANUAL]);

const HORUS = Object.freeze({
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
});

export const PROFILES = {
    horus: HORUS,
    gx12: Object.freeze({
        core: Object.freeze({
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
    }),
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
    }),

    // As the Horus, so pilots coming from the Mark II find everything in its place
    tx16smk3: HORUS,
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
    }),
    // The TX15 layout on the same places, by the T15's names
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
    }),
    // As the Pocket; the push button is SF here, SE latches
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
    }),
};

// The proposals above are made for fixed wings. Other platforms get the same switches with the modes their FC offers.
export const WIZARD_PLATFORMS = Object.freeze({ airplane: 'airplane', multirotor: 'multirotor', other: 'other' });

export function wizardPlatform(platformType) {
    if (!Number.isInteger(platformType)) return null;
    if (platformType === 1) return WIZARD_PLATFORMS.airplane;
    if (platformType === 0 || platformType === 3) return WIZARD_PLATFORMS.multirotor;
    return WIZARD_PLATFORMS.other;
}

export function presetProfile(id) {
    return PROFILES[id] && (PROFILES[id].presets || PROFILES[id]);
}

// INAV offers MANUAL only on airplanes, rovers and boats (fc_msp_box.c:281-284)
const MR_STAB_MODES = Object.freeze([BOX.ANGLE, BOX.HORIZON, ACRO]);

// knownIds: the box ids the FC offers, null = not known. A mode it does not offer leaves its position free; without a GPS
// that is NAV RTH (fc_msp_box.c:245-248).
export function platformProfile(profile, platform, knownIds = null) {
    if (!profile || !platform || platform === WIZARD_PLATFORMS.airplane) return profile;
    const known = Array.isArray(knownIds) ? new Set(knownIds) : null;
    const offered = (value) => (value === ACRO || value === null || !known || known.has(value) ? value : null);
    const { STAB } = profile.core;
    const modes = platform === WIZARD_PLATFORMS.multirotor ? MR_STAB_MODES : STAB?.modes;
    return Object.freeze({
        ...profile,
        core: Object.freeze({
            ARM: profile.core.ARM,
            RTH: !known || known.has(BOX.NAV_RTH) ? profile.core.RTH : null,
            STAB: STAB && Object.freeze({ sw: STAB.sw, modes: Object.freeze(modes.map(offered)) }),
        }),
        platform,
    });
}
