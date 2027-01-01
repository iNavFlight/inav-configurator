'use strict';

// INAV modes by their permanent box id, which MSP_MODE_RANGES and MSP_SET_MODE_RANGE carry. `line`: where the box stands in
// src/main/fc/fc_msp_box.c (maintenance-10.x). THERMAL CALIBRATE is not in that firmware (id from js/flightModes.js).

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

// Modes of the same exclusive group must never be on at the same time from one switch position
export const MODES = Object.freeze([
    { id: BOX.ARM, name: 'ARM' },
    { id: BOX.ANGLE, name: 'ANGLE', exclusive: 'stab' },
    { id: BOX.HORIZON, name: 'HORIZON', exclusive: 'stab' },
    { id: BOX.NAV_ALTHOLD, name: 'NAV ALTHOLD' },
    { id: BOX.HEADING_HOLD, name: 'HEADING HOLD' },
    { id: BOX.HEADFREE, name: 'HEADFREE' },
    { id: BOX.HEADADJ, name: 'HEADADJ' },
    { id: BOX.CAMSTAB, name: 'CAMSTAB' },
    { id: BOX.NAV_RTH, name: 'NAV RTH', exclusive: 'nav' },
    { id: BOX.NAV_POSHOLD, name: 'NAV POSHOLD', exclusive: 'nav' },
    { id: BOX.MANUAL, name: 'MANUAL', exclusive: 'stab' },
    { id: BOX.BEEPER, name: 'BEEPER' },
    { id: BOX.LEDS_OFF, name: 'LEDS OFF' },
    { id: BOX.LIGHTS, name: 'LIGHTS' },
    { id: BOX.OSD_OFF, name: 'OSD OFF' },
    { id: BOX.TELEMETRY, name: 'TELEMETRY' },
    { id: BOX.AUTO_TUNE, name: 'AUTO TUNE' },
    { id: BOX.BLACKBOX, name: 'BLACKBOX' },
    { id: BOX.FAILSAFE, name: 'FAILSAFE' },
    { id: BOX.NAV_WP, name: 'NAV WP', exclusive: 'nav' },
    { id: BOX.AIR_MODE, name: 'AIR MODE' },
    { id: BOX.HOME_RESET, name: 'HOME RESET' },
    { id: BOX.GCS_NAV, name: 'GCS NAV' },
    { id: BOX.FPV_ANGLE_MIX, name: 'FPV ANGLE MIX' },
    { id: BOX.SURFACE, name: 'SURFACE' },
    { id: BOX.FLAPERON, name: 'FLAPERON' },
    { id: BOX.TURN_ASSIST, name: 'TURN ASSIST' },
    { id: BOX.NAV_LAUNCH, name: 'NAV LAUNCH' },
    { id: BOX.SERVO_AUTOTRIM, name: 'SERVO AUTOTRIM' },
    { id: BOX.CAMERA_CONTROL_1, name: 'CAMERA CONTROL 1' },
    { id: BOX.CAMERA_CONTROL_2, name: 'CAMERA CONTROL 2' },
    { id: BOX.CAMERA_CONTROL_3, name: 'CAMERA CONTROL 3' },
    { id: BOX.OSD_ALT_1, name: 'OSD ALT 1', exclusive: 'osd' },
    { id: BOX.OSD_ALT_2, name: 'OSD ALT 2', exclusive: 'osd' },
    { id: BOX.OSD_ALT_3, name: 'OSD ALT 3', exclusive: 'osd' },
    { id: BOX.NAV_COURSE_HOLD, name: 'NAV COURSE HOLD', exclusive: 'nav' },
    { id: BOX.MC_BRAKING, name: 'MC BRAKING' },
    { id: BOX.USER1, name: 'USER1' },
    { id: BOX.USER2, name: 'USER2' },
    { id: BOX.LOITER_CHANGE, name: 'LOITER CHANGE' },
    { id: BOX.MSP_RC_OVERRIDE, name: 'MSP RC OVERRIDE' },
    { id: BOX.PREARM, name: 'PREARM' },
    { id: BOX.TURTLE, name: 'TURTLE' },
    { id: BOX.NAV_CRUISE, name: 'NAV CRUISE', exclusive: 'nav' },
    { id: BOX.AUTO_LEVEL_TRIM, name: 'AUTO LEVEL TRIM' },
    { id: BOX.WP_PLANNER, name: 'WP PLANNER' },
    { id: BOX.SOARING, name: 'SOARING' },
    { id: BOX.USER3, name: 'USER3' },
    { id: BOX.USER4, name: 'USER4' },
    { id: BOX.MISSION_CHANGE, name: 'MISSION CHANGE' },
    { id: BOX.BEEPER_MUTE, name: 'BEEPER MUTE' },
    { id: BOX.MULTI_FUNCTION, name: 'MULTI FUNCTION' },
    { id: BOX.MIXER_PROFILE_2, name: 'MIXER PROFILE 2' },
    { id: BOX.MIXER_TRANSITION, name: 'MIXER TRANSITION' },
    { id: BOX.ANGLE_HOLD, name: 'ANGLE HOLD' },
    { id: BOX.GIMBAL_LEVEL_TILT, name: 'GIMBAL LEVEL TILT' },
    { id: BOX.GIMBAL_LEVEL_ROLL, name: 'GIMBAL LEVEL ROLL' },
    { id: BOX.GIMBAL_CENTER, name: 'GIMBAL CENTER' },
    { id: BOX.GIMBAL_HEADTRACKER, name: 'GIMBAL HEADTRACKER' },
    { id: BOX.AUTO_SPEED, name: 'AUTO SPEED' },
    { id: BOX.TERRAIN_AGL_HOLD, name: 'TERRAIN AGL HOLD' },
    { id: BOX.IN_FLIGHT_MENU, name: 'IN FLIGHT MENU' },
    { id: BOX.THRUST_REVERSE, name: 'THRUST REVERSE' },
    { id: BOX.THERMAL_CALIBRATE, name: 'THERMAL CALIBRATE' },
].map(Object.freeze));

const BY_ID = new Map(MODES.map((m) => [m.id, m]));

export function modeById(id) {
    return BY_ID.get(id) || null;
}

export function modeName(id) {
    const mode = modeById(id);
    return mode ? mode.name : `box #${id}`;
}

// Modes that change what the aircraft does at once (motor direction, mixer, who steers): never on a
// knob or slider, where a brush with the sleeve would switch them.
export const DRASTIC_MODES = Object.freeze([BOX.MSP_RC_OVERRIDE, BOX.TURTLE, BOX.MIXER_PROFILE_2, BOX.MIXER_TRANSITION, BOX.THRUST_REVERSE]);

// Modes that must hold their state: placing them on a momentary/6-pos element is a warning.
export const LATCH_REQUIRED = Object.freeze([BOX.ARM, BOX.NAV_RTH, BOX.FAILSAFE, BOX.MANUAL, ...DRASTIC_MODES]);
