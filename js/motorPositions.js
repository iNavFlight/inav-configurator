'use strict';

// Motor positions on the frame pictures in resources/motor_order/*.svg, shared by
// the Mixer Wizard (tabs/mixer.js) and the motor reorder dialog (Outputs tab).
// Coordinates are px in the pictures' 200x200 viewBox; index i is the arm of
// preset motorMixer[i], which is also the motor number i + 1 drawn in the SVG.

// SVG arm-tip positions (200×200 viewbox px) keyed by preset image name.
// Index i corresponds to motorMixer[i] — the physical arm for that mixer slot.
// Coordinates match the motor numbering shown in resources/motor_order/*.svg.
// Presets with coaxial stacked motors (octo_x8, y4, y6) are intentionally
// omitted — multiple motors share the same physical position, making visual
// identification ambiguous.
export const WIZARD_MOTOR_POSITIONS = {
    'quad_x':      [{x:160,y:160},{x:160,y:40},{x:40,y:160},{x:40,y:40}],
    'quad_p':      [{x:100,y:160},{x:160,y:100},{x:40,y:100},{x:100,y:40}],
    'vtail_quad':  [{x:140,y:160},{x:160,y:40},{x:60,y:160},{x:40,y:40}],
    'atail_quad':  [{x:60,y:160},{x:160,y:40},{x:140,y:160},{x:40,y:40}],
    'hex_x':       [{x:130,y:48},{x:160,y:100},{x:130,y:152},{x:70,y:152},{x:40,y:100},{x:70,y:48}],
    'hex_p':       [{x:100,y:40},{x:152,y:70},{x:152,y:130},{x:100,y:160},{x:48,y:130},{x:48,y:70}],
    'octo_flat_x': [{x:127,y:35},{x:165,y:73},{x:165,y:127},{x:127,y:165},{x:73,y:165},{x:35,y:127},{x:35,y:73},{x:73,y:35}],
    'octo_flat_p': [{x:100,y:30},{x:150,y:51},{x:170,y:100},{x:150,y:150},{x:100,y:170},{x:51,y:150},{x:30,y:100},{x:51,y:51}],
    'tri':         [{x:100,y:160},{x:160,y:40},{x:40,y:40}],
};

// Coaxial frames, used by the reorder dialog only: the Mixer Wizard keeps them
// off on purpose (see above), so they stay out of WIZARD_MOTOR_POSITIONS.
//
// The pictures draw each lower propeller as its own circle (radius 28), offset
// from the upper one away from the frame centre - Betaflight's reorder canvas
// does the same, with the lower motors on the larger radius
// (MotorOutputReorderingConfig.ts: frameRadius2 for Octo X8, 1.1 vs 0.7 for
// Y4/Y6). Upper and lower circles overlap, so each target sits on the part of
// its own circle that the partner circle does not cover: the upper target is
// moved towards the centre, the lower one away from it.
//
// Circle centres in the SVGs (upper / lower):
//   octo_x8: motors 1-4 at (150,150) (150,50) (50,150) (50,50),
//            motors 5-8 at (170,170) (170,30) (30,170) (30,30)
//   y6:      motors 1-3 at (100,140) (145,55) (55,55),
//            motors 4-6 at (100,170) (170,30) (30,30)
//   y4:      motor 1 at (100,140) above motor 3 at (100,170); 2 and 4 single
export const COAXIAL_MOTOR_POSITIONS = {
    'octo_x8': [{x:146,y:146},{x:146,y:54},{x:54,y:146},{x:54,y:54},
                {x:178,y:178},{x:178,y:22},{x:22,y:178},{x:22,y:22}],
    'y6':      [{x:100,y:134},{x:141,y:59},{x:59,y:59},
                {x:100,y:182},{x:178,y:22},{x:22,y:22}],
    'y4':      [{x:100,y:134},{x:160,y:40},{x:100,y:182},{x:40,y:40}],
};

// Positions the reorder dialog offers for a preset image, or null if it has none.
export function getReorderMotorPositions(image) {
    if (Object.prototype.hasOwnProperty.call(WIZARD_MOTOR_POSITIONS, image)) {
        return WIZARD_MOTOR_POSITIONS[image];
    }
    if (Object.prototype.hasOwnProperty.call(COAXIAL_MOTOR_POSITIONS, image)) {
        return COAXIAL_MOTOR_POSITIONS[image];
    }
    return null;
}

// True for the frames whose lower motors get their own, smaller targets.
export function isCoaxialImage(image) {
    return Object.prototype.hasOwnProperty.call(COAXIAL_MOTOR_POSITIONS, image);
}
