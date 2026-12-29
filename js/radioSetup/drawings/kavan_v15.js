'use strict';

// KAVAN V15. Format: index.js.
export default {
    source: 'Front read by eye from a straight product photo (aerobertics.be); SA to SD, S1, S2 and the trims as printed on the radio, SE and SF from the KAVAN quick start guide. Shoulder from the straight figure from above in that guide, the two buttons on the back from its back figure, mirrored to the pilot\'s view. The front keys are printed SG, SH, SJ and SK, but the Ethos 26.2.1 release notes call the two buttons on the back SG and SH; here the back buttons are SG and SH, the front keys SW1 to SW4. Assumed: SG left, SH right and how Ethos names the front keys. Shoulder depth enlarged for the symbols.',
    front: {
        height: 79.1,
        behind: [
            // carrying bar, levers of the shoulder switches, feet
            { role: 'part', d: 'M17.8,-5 H82.2 L84.2,-3.6 V4 H15.8 V-3.6 Z' },
            { role: 'part', d: 'M10.2,5 L6.6,-5.6 L8.8,-6.4 L12,4.4 Z', mirror: true },
            { role: 'part', rect: [14.4, 77.6, 11, 2.4, 0.8], mirror: true },
        ],
        body: 'M25.4,0 H74.6 L86,4.4 L97,8.4 Q100,9.8 100,12.8 V73 Q99.8,75.4 97.6,76.3 L86.4,78.6 Q83.6,79.1 80,79.1 H20 Q16.4,79.1 13.6,78.6 L2.4,76.3 Q0.2,75.4 0,73 V12.8 Q0,9.8 3,8.4 L14,4.4 Z',
        details: [
            { role: 'panel', circle: [19.2, 32.8, 15.5], mirror: true },
            { role: 'edge', d: 'M25.6,11.8 Q40.6,17.6 41,33 Q40.4,50 26,55.2', mirror: true },
            // screen tower
            { role: 'part', d: 'M28,-24.3 H72 Q74.6,-24.3 74.6,-21.6 L74.4,11.6 H25.6 L25.4,-21.6 Q25.4,-24.3 28,-24.3 Z' },
            { role: 'panel', d: 'M28.2,-20.3 H71.8 Q73.5,-20.3 73.5,-18.6 L72.7,9 Q72.6,10.4 71.2,10.4 H28.8 Q27.4,10.4 27.3,9 L26.5,-18.6 Q26.5,-20.3 28.2,-20.3 Z' },
            { role: 'screen', rect: [32.1, -14.9, 35.8, 20.2, 0.5] },
            { role: 'key', circle: [50, 32.6, 2.9] },
            { role: 'edge', line: [50, 29.7, 50, 35.5] },
            { role: 'edge', circle: [50, 44.3, 6.6] },
            { role: 'key', circle: [50, 44.3, 5] },
            { role: 'key', circle: [50, 44.3, 3.8] },
            { role: 'edge', d: 'M46.6,64.2 H53.4' },
            // menu cross and rotary knob
            { role: 'key', d: 'M21.2,59 H25.4 V62 L23.3,64 L21.2,62 Z' },
            { role: 'key', d: 'M21.2,73.2 H25.4 V70.2 L23.3,68.2 L21.2,70.2 Z' },
            { role: 'key', d: 'M16.2,64 V68.2 H19.2 L21.2,66.1 L19.2,64 Z' },
            { role: 'key', d: 'M30.4,64 V68.2 H27.4 L25.4,66.1 L27.4,64 Z' },
            { role: 'key', circle: [23.3, 66.1, 1.5] },
            { role: 'key', circle: [76.7, 66.1, 7.4] },
            { role: 'key', circle: [76.7, 66.1, 4.2] },
        ],
        sticks: [{ x: 19.2, y: 32.8, r: 12.9 }, { x: 80.8, y: 32.8, r: 12.9 }],
        trims: [
            { name: 'T3', x: 38.3, y: 32.7, orient: 'v', len: 7.4 },
            { name: 'T2', x: 61.7, y: 32.7, orient: 'v', len: 7.4 },
            { name: 'T4', x: 19.1, y: 52.2, orient: 'h', len: 7.4 },
            { name: 'T1', x: 80.9, y: 52.2, orient: 'h', len: 7.4 },
        ],
    },
    top: {
        depth: 34,
        behind: [
            // carrying bar
            { role: 'part', d: 'M27,32 L15,38.4 Q14,39 14,40.4 V43 Q14,45.6 16.6,45.6 H83.4 Q86,45.6 86,43 V40.4 Q86,39 85,38.4 L73,32 H67 L75.6,37.6 Q76.8,38.4 76.8,39.4 V41 H23.2 V39.4 Q23.2,38.4 24.4,37.6 L33,32 Z' },
        ],
        body: 'M0.2,-4.4 V21.6 Q1,27 4.4,30 Q9,33.4 18,34 H82 Q91,33.4 95.6,30 Q99,27 99.8,21.6 V-4.4 Z',
        details: [
            { role: 'edge', d: 'M0.4,14.2 H25.8', mirror: true },
            // block under the screen tower with the two jacks
            { role: 'panel', d: 'M25.8,0 V14.2 Q26.6,21.6 32.2,25 H67.8 Q73.4,21.6 74.2,14.2 V0 Z' },
            { role: 'edge', d: 'M38,25 V28 H50', mirror: true },
            { role: 'part', circle: [32, 13.6, 1.8], mirror: true },
        ],
    },
    controls: {
        SA: { face: 'front', x: 7.5, y: 11.7, basis: 'photo' },
        SB: { face: 'front', x: 17.7, y: 7.9, basis: 'photo' },
        SC: { face: 'front', x: 82.3, y: 7.9, basis: 'photo' },
        SD: { face: 'front', x: 92.5, y: 11.7, basis: 'photo' },
        SE: { face: 'top', x: 11, y: 13.9, basis: 'manual' },
        SF: { face: 'top', x: 89, y: 13.9, basis: 'manual' },
        SG: { face: 'top', x: 31.9, y: 34, on: 'rear', verified: false, basis: 'manual' },
        SH: { face: 'top', x: 68.1, y: 34, on: 'rear', verified: false, basis: 'manual' },
        SW1: { face: 'front', x: 38.8, y: 57, verified: false, basis: 'photo' },
        SW2: { face: 'front', x: 46.3, y: 57, basis: 'photo' },
        SW3: { face: 'front', x: 53.7, y: 57, basis: 'photo' },
        SW4: { face: 'front', x: 61.2, y: 57, basis: 'photo' },
        P1: { label: 'S1', face: 'front', x: 41.5, y: 16.5, r: 3, basis: 'photo' },
        P2: { label: 'S2', face: 'front', x: 58.5, y: 16.5, r: 3, basis: 'photo' },
        SL1: { face: 'front', x: -0.8, y: 17.3, on: 'side', orient: 'v', len: 9, basis: 'photo' },
        SL2: { face: 'front', x: 100.8, y: 17.3, on: 'side', orient: 'v', len: 9, basis: 'photo' },
    },
};
