'use strict';

// INAV flight-mode boxes referenced by the Modes & Radio Wizard, keyed by their PERMANENT id.
// The permanent id is what MSP_MODE_RANGES / MSP_SET_MODE_RANGE carry (firmware
// src/main/fc/fc_msp.c MSP_SET_MODE_RANGE -> findBoxByPermanentId), so profiles reference
// modes by these ids and never by display name. Source of every entry:
// inav/src/main/fc/fc_msp_box.c (maintenance-10.x), line given in `line`. Every mode the tab's list
// can show is here (js/flightModes.js), so each of them can sit on a switch. Two exceptions from the
// source: THERMAL CALIBRATE is not in that firmware yet (line null, id from js/flightModes.js), and
// KILLSWITCH (38) is left out, no firmware this Configurator supports has it.
// Pure data, no DOM/FC dependencies (unit-tested in tests/radio-setup-*.test.mjs).

export const BOX = Object.freeze({
    ARM: 0,
    ANGLE: 1,
    HORIZON: 2,
    NAV_ALTHOLD: 3,
    HEADING_HOLD: 5,
    HEADFREE: 6,
    HEADADJ: 7,
    CAMSTAB: 8,
    NAV_RTH: 10,
    NAV_POSHOLD: 11,
    MANUAL: 12,
    BEEPER: 13,
    LEDS_OFF: 15,
    LIGHTS: 16,
    OSD_OFF: 19,
    TELEMETRY: 20,
    AUTO_TUNE: 21,
    BLACKBOX: 26,
    FAILSAFE: 27,
    NAV_WP: 28,
    AIR_MODE: 29,
    HOME_RESET: 30,
    GCS_NAV: 31,
    FPV_ANGLE_MIX: 32,
    SURFACE: 33,
    FLAPERON: 34,
    TURN_ASSIST: 35,
    NAV_LAUNCH: 36,
    SERVO_AUTOTRIM: 37,
    CAMERA_CONTROL_1: 39,
    CAMERA_CONTROL_2: 40,
    CAMERA_CONTROL_3: 41,
    OSD_ALT_1: 42,
    OSD_ALT_2: 43,
    OSD_ALT_3: 44,
    NAV_COURSE_HOLD: 45,
    MC_BRAKING: 46,
    USER1: 47,
    USER2: 48,
    LOITER_CHANGE: 49,
    MSP_RC_OVERRIDE: 50,
    PREARM: 51,
    TURTLE: 52,
    NAV_CRUISE: 53,
    AUTO_LEVEL_TRIM: 54,
    WP_PLANNER: 55,
    SOARING: 56,
    USER3: 57,
    USER4: 58,
    MISSION_CHANGE: 59,
    BEEPER_MUTE: 60,
    MULTI_FUNCTION: 61,
    MIXER_PROFILE_2: 62,
    MIXER_TRANSITION: 63,
    ANGLE_HOLD: 64,
    GIMBAL_LEVEL_TILT: 65,
    GIMBAL_LEVEL_ROLL: 66,
    GIMBAL_CENTER: 67,
    GIMBAL_HEADTRACKER: 68,
    AUTO_SPEED: 69,
    TERRAIN_AGL_HOLD: 70,
    IN_FLIGHT_MENU: 71,
    THRUST_REVERSE: 72,
    THERMAL_CALIBRATE: 73,
});

// ACRO is no box in INAV: it is the state without ANGLE/HORIZON/MANUAL. A cell holding ACRO
// is occupied (nothing else may be put there) but never produces a mode range.
export const ACRO = 'ACRO';

// group: UI grouping. exclusive: modes of the same exclusive group must never be active at
// the same time from one switch position (overlapping ranges on one channel).
export const MODES = Object.freeze([
    { id: BOX.ARM, name: 'ARM', group: 'core', line: 60 },
    { id: BOX.ANGLE, name: 'ANGLE', group: 'stab', exclusive: 'stab', line: 61 },
    { id: BOX.HORIZON, name: 'HORIZON', group: 'stab', exclusive: 'stab', line: 62 },
    { id: BOX.NAV_ALTHOLD, name: 'NAV ALTHOLD', group: 'nav', line: 63 },
    { id: BOX.HEADING_HOLD, name: 'HEADING HOLD', group: 'stab', line: 64 },
    { id: BOX.HEADFREE, name: 'HEADFREE', group: 'stab', line: 65 },
    { id: BOX.HEADADJ, name: 'HEADADJ', group: 'stab', line: 66 },
    { id: BOX.CAMSTAB, name: 'CAMSTAB', group: 'other', line: 67 },
    { id: BOX.NAV_RTH, name: 'NAV RTH', group: 'core', exclusive: 'nav', line: 68 },
    { id: BOX.NAV_POSHOLD, name: 'NAV POSHOLD', group: 'nav', exclusive: 'nav', line: 69 },
    { id: BOX.MANUAL, name: 'MANUAL', group: 'stab', exclusive: 'stab', line: 70 },
    { id: BOX.BEEPER, name: 'BEEPER', group: 'other', line: 71 },
    { id: BOX.LEDS_OFF, name: 'LEDS OFF', group: 'other', line: 72 },
    { id: BOX.LIGHTS, name: 'LIGHTS', group: 'other', line: 73 },
    { id: BOX.OSD_OFF, name: 'OSD OFF', group: 'other', line: 74 },
    { id: BOX.TELEMETRY, name: 'TELEMETRY', group: 'other', line: 75 },
    { id: BOX.AUTO_TUNE, name: 'AUTO TUNE', group: 'tune', line: 76 },
    { id: BOX.BLACKBOX, name: 'BLACKBOX', group: 'other', line: 77 },
    { id: BOX.FAILSAFE, name: 'FAILSAFE', group: 'core', line: 78 },
    { id: BOX.NAV_WP, name: 'NAV WP', group: 'nav', exclusive: 'nav', line: 79 },
    { id: BOX.AIR_MODE, name: 'AIR MODE', group: 'stab', line: 80 },
    { id: BOX.HOME_RESET, name: 'HOME RESET', group: 'nav', line: 81 },
    { id: BOX.GCS_NAV, name: 'GCS NAV', group: 'nav', line: 82 },
    { id: BOX.FPV_ANGLE_MIX, name: 'FPV ANGLE MIX', group: 'stab', line: 83 },
    { id: BOX.SURFACE, name: 'SURFACE', group: 'nav', line: 84 },
    { id: BOX.FLAPERON, name: 'FLAPERON', group: 'stab', line: 85 },
    { id: BOX.TURN_ASSIST, name: 'TURN ASSIST', group: 'stab', line: 86 },
    { id: BOX.NAV_LAUNCH, name: 'NAV LAUNCH', group: 'nav', line: 87 },
    { id: BOX.SERVO_AUTOTRIM, name: 'SERVO AUTOTRIM', group: 'tune', line: 88 },
    { id: BOX.CAMERA_CONTROL_1, name: 'CAMERA CONTROL 1', group: 'other', line: 89 },
    { id: BOX.CAMERA_CONTROL_2, name: 'CAMERA CONTROL 2', group: 'other', line: 90 },
    { id: BOX.CAMERA_CONTROL_3, name: 'CAMERA CONTROL 3', group: 'other', line: 91 },
    { id: BOX.OSD_ALT_1, name: 'OSD ALT 1', group: 'other', exclusive: 'osd', line: 92 },
    { id: BOX.OSD_ALT_2, name: 'OSD ALT 2', group: 'other', exclusive: 'osd', line: 93 },
    { id: BOX.OSD_ALT_3, name: 'OSD ALT 3', group: 'other', exclusive: 'osd', line: 94 },
    { id: BOX.NAV_COURSE_HOLD, name: 'NAV COURSE HOLD', group: 'nav', exclusive: 'nav', line: 95 },
    { id: BOX.MC_BRAKING, name: 'MC BRAKING', group: 'stab', line: 96 },
    { id: BOX.USER1, name: 'USER1', group: 'other', line: 97 },
    { id: BOX.USER2, name: 'USER2', group: 'other', line: 98 },
    { id: BOX.LOITER_CHANGE, name: 'LOITER CHANGE', group: 'nav', line: 101 },
    { id: BOX.MSP_RC_OVERRIDE, name: 'MSP RC OVERRIDE', group: 'other', line: 102 },
    { id: BOX.PREARM, name: 'PREARM', group: 'other', line: 103 },
    { id: BOX.TURTLE, name: 'TURTLE', group: 'other', line: 104 },
    { id: BOX.NAV_CRUISE, name: 'NAV CRUISE', group: 'nav', exclusive: 'nav', line: 105 },
    { id: BOX.AUTO_LEVEL_TRIM, name: 'AUTO LEVEL TRIM', group: 'tune', line: 106 },
    { id: BOX.WP_PLANNER, name: 'WP PLANNER', group: 'nav', line: 107 },
    { id: BOX.SOARING, name: 'SOARING', group: 'nav', line: 108 },
    { id: BOX.USER3, name: 'USER3', group: 'other', line: 99 },
    { id: BOX.USER4, name: 'USER4', group: 'other', line: 100 },
    { id: BOX.MISSION_CHANGE, name: 'MISSION CHANGE', group: 'nav', line: 109 },
    { id: BOX.BEEPER_MUTE, name: 'BEEPER MUTE', group: 'other', line: 110 },
    { id: BOX.MULTI_FUNCTION, name: 'MULTI FUNCTION', group: 'tune', line: 111 },
    { id: BOX.MIXER_PROFILE_2, name: 'MIXER PROFILE 2', group: 'other', line: 112 },
    { id: BOX.MIXER_TRANSITION, name: 'MIXER TRANSITION', group: 'other', line: 113 },
    { id: BOX.ANGLE_HOLD, name: 'ANGLE HOLD', group: 'stab', line: 114 },
    { id: BOX.GIMBAL_LEVEL_TILT, name: 'GIMBAL LEVEL TILT', group: 'other', line: 115 },
    { id: BOX.GIMBAL_LEVEL_ROLL, name: 'GIMBAL LEVEL ROLL', group: 'other', line: 116 },
    { id: BOX.GIMBAL_CENTER, name: 'GIMBAL CENTER', group: 'other', line: 117 },
    { id: BOX.GIMBAL_HEADTRACKER, name: 'GIMBAL HEADTRACKER', group: 'other', line: 118 },
    { id: BOX.AUTO_SPEED, name: 'AUTO SPEED', group: 'other', line: 119 },
    { id: BOX.TERRAIN_AGL_HOLD, name: 'TERRAIN AGL HOLD', group: 'nav', line: 120 },
    { id: BOX.IN_FLIGHT_MENU, name: 'IN FLIGHT MENU', group: 'other', line: 121 },
    { id: BOX.THRUST_REVERSE, name: 'THRUST REVERSE', group: 'other', line: 122 },
    { id: BOX.THERMAL_CALIBRATE, name: 'THERMAL CALIBRATE', group: 'other', line: null },
].map(Object.freeze));

const BY_ID = new Map(MODES.map((m) => [m.id, m]));

export function modeById(id) {
    return BY_ID.get(id) || null;
}

// Name of a box id, "box #<id>" for one not in MODES
export function modeName(id) {
    const mode = modeById(id);
    return mode ? mode.name : `box #${id}`;
}

// Modes that change what the aircraft does at once (motor direction, mixer, who steers): never on a
// knob or slider, where a brush with the sleeve would switch them.
export const DRASTIC_MODES = Object.freeze([BOX.MSP_RC_OVERRIDE, BOX.TURTLE, BOX.MIXER_PROFILE_2, BOX.MIXER_TRANSITION, BOX.THRUST_REVERSE]);

// Modes that must hold their state: placing them on a momentary/6-pos element is a warning.
export const LATCH_REQUIRED = Object.freeze([BOX.ARM, BOX.NAV_RTH, BOX.FAILSAFE, BOX.MANUAL, ...DRASTIC_MODES]);
