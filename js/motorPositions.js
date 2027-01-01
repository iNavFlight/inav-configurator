'use strict';

// Motor positions on the frame pictures in resources/motor_order/*.svg, shared by the Mixer Wizard
// (tabs/mixer.js) and the motor reorder dialog (js/motorReorderOutputs.js): px in the pictures' 200 x 200
// viewBox. Index i is the arm of preset motorMixer[i], the one its roll and pitch weights point to.
// octo_flat_p.svg numbers the motors 45 degrees turned against its preset; the targets follow the preset.
//
// The pictures of the coaxial frames draw upper and lower propellers as overlapping circles. Each target sits
// on the part of its own circle that the other one does not cover: upper motors inwards, lower ones outwards.
const MOTOR_POSITIONS = {
    'quad_x':      [{x:160,y:160},{x:160,y:40},{x:40,y:160},{x:40,y:40}],
    'quad_p':      [{x:100,y:160},{x:160,y:100},{x:40,y:100},{x:100,y:40}],
    'vtail_quad':  [{x:140,y:160},{x:160,y:40},{x:60,y:160},{x:40,y:40}],
    'atail_quad':  [{x:60,y:160},{x:160,y:40},{x:140,y:160},{x:40,y:40}],
    'hex_x':       [{x:130,y:152},{x:130,y:48},{x:70,y:152},{x:70,y:48},{x:160,y:100},{x:40,y:100}],
    'hex_p':       [{x:152,y:130},{x:152,y:70},{x:48,y:130},{x:48,y:70},{x:100,y:40},{x:100,y:160}],
    'octo_flat_x': [{x:35,y:73},{x:127,y:35},{x:165,y:127},{x:73,y:165},{x:73,y:35},{x:165,y:73},{x:127,y:165},{x:35,y:127}],
    'octo_flat_p': [{x:51,y:51},{x:150,y:51},{x:150,y:150},{x:51,y:150},{x:100,y:30},{x:170,y:100},{x:100,y:170},{x:30,y:100}],
    'tri':         [{x:100,y:160},{x:160,y:40},{x:40,y:40}],
    'octo_x8':     [{x:146,y:146},{x:146,y:54},{x:54,y:146},{x:54,y:54},
                    {x:178,y:178},{x:178,y:22},{x:22,y:178},{x:22,y:22}],
    'y6':          [{x:100,y:134},{x:141,y:59},{x:59,y:59},
                    {x:100,y:182},{x:178,y:22},{x:22,y:22}],
    'y4':          [{x:100,y:134},{x:160,y:40},{x:100,y:182},{x:40,y:40}],
};

// Click targets for a preset image, or null if the frame has none.
export function getMotorPositions(image) {
    return MOTOR_POSITIONS[image] ?? null;
}
