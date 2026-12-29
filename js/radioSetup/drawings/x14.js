'use strict';

// FrSky Twin X14/X14S/X14RS, Turnigy T14. Format: index.js.
export default {
    source: 'Front read by eye from the maker\'s straight product photo of the X14 (frsky-rc.com), the other versions compared with it; SA to SD, S1, S2 and the trims as printed on the radio, SE and SF from the X14 and X14RS manuals. Shoulder from the photos of the back at an angle (maker, rc-soar.blogspot.com), depth about a tenth uncertain, the antenna drawn leaning back. The two buttons on the back are SWI and SWJ in the manual but SG and SH in Ethos; their sides changed with Ethos 26.1, SG left is from a user report only. Assumed as well: the numbering of SW1 to SW4. Shoulder depth enlarged for the symbols.',
    front: {
        height: 79.2,
        behind: [
            // T antenna, levers of the shoulder switches, feet
            { role: 'part', d: 'M19.6,-19.5 H80.4 Q83,-18.6 83.3,-16 Q83,-14.4 81.6,-14.2 L59,-12.2 Q56.6,-11.8 56,-9.6 L54.3,2 H45.7 L44,-9.6 Q43.4,-11.8 41,-12.2 L18.4,-14.2 Q17,-14.4 16.7,-16 Q17,-18.6 19.6,-19.5 Z' },
            { role: 'part', d: 'M16.2,4.4 L14.2,-3.2 L16.8,-3.8 L17.8,4 Z', mirror: true },
            { role: 'part', rect: [24.8, 77.8, 5.3, 2.4, 0.4], mirror: true },
        ],
        body: 'M50,0 Q72,0 84,3 Q95,5.6 98.4,13.4 Q100,17 100,22 V64.5 Q99.8,70.4 96.4,73.4 Q93.6,76 90,76.9 L80.6,78.7 Q77,79.2 74,79.2 H26 Q23,79.2 19.4,78.7 L10,76.9 Q6.4,76 3.6,73.4 Q0.2,70.4 0,64.5 V22 Q0,17 1.6,13.4 Q5,5.6 16,3 Q28,0 50,0 Z',
        details: [
            { role: 'edge', d: 'M28.6,2.2 Q28.2,8 25.6,10.2 L30,15.4 Q30.8,16.2 32,16.2 H50', mirror: true },
            { role: 'panel', circle: [19.4, 31.8, 14.8], mirror: true },
            { role: 'panel', d: 'M45.4,17.8 H54.6 L56.2,19.2 V21 L54.6,22.4 H45.4 L43.8,21 V19.2 Z' },
            { role: 'edge', d: 'M46,20.1 H54' },
            { role: 'panel', d: 'M50,24.7 Q54.7,24.7 54.7,29.4 L53.8,37.6 Q53.2,41.6 50,41.6 Q46.8,41.6 46.2,37.6 L45.3,29.4 Q45.3,24.7 50,24.7 Z' },
            { role: 'key', circle: [50, 29.6, 3.7] },
            { role: 'key', circle: [50, 37.6, 3] },
            { role: 'edge', line: [50, 34.6, 50, 40.6] },
            { role: 'panel', rect: [27.8, 48.9, 44.4, 26.5, 1.8] },
            { role: 'screen', rect: [32.8, 52.8, 34.4, 19, 0.4] },
            { role: 'edge', circle: [18.8, 62.5, 8.3], mirror: true },
            { role: 'key', circle: [18.8, 62.5, 7.1], mirror: true },
            { role: 'key', circle: [18.8, 62.5, 3.6] },
            { role: 'key', circle: [81.2, 62.5, 4.6] },
        ],
        sticks: [{ x: 19.4, y: 31.8, r: 12.4 }, { x: 80.6, y: 31.8, r: 12.4 }],
        trims: [
            { name: 'T3', x: 40.5, y: 31.7, orient: 'v', len: 6 },
            { name: 'T2', x: 59.5, y: 31.7, orient: 'v', len: 6 },
            { name: 'T4', x: 18.3, y: 50.2, orient: 'h', len: 6 },
            { name: 'T1', x: 81.7, y: 50.2, orient: 'h', len: 6 },
        ],
    },
    top: {
        depth: 34,
        behind: [],
        body: 'M0.2,-6 V13 Q0.6,24.6 8.6,30 Q14.6,34 24,34 H76 Q85.4,34 91.4,30 Q99.4,24.6 99.8,13 V-6 Z',
        details: [
            { role: 'edge', d: 'M0.6,12 Q16,20.6 50,20.6', mirror: true },
            { role: 'edge', d: 'M17,32 Q32,29.4 50,29.4', mirror: true },
            { role: 'part', circle: [27, 19.2, 1.5], mirror: true },
            // T antenna, leaning back a little
            { role: 'part', rect: [44.8, 13.4, 10.4, 10, 1.2] },
            { role: 'part', rect: [16.7, 22.4, 66.6, 4.8, 1.8] },
        ],
    },
    controls: {
        SA: { face: 'front', x: 12.1, y: 8.5, basis: 'photo' },
        SB: { face: 'front', x: 22, y: 5.8, basis: 'photo' },
        SC: { face: 'front', x: 78, y: 5.8, basis: 'photo' },
        SD: { face: 'front', x: 87.9, y: 8.5, basis: 'photo' },
        SE: { face: 'top', x: 16.8, y: 17, basis: 'photo' },
        SF: { face: 'top', x: 83.2, y: 17, basis: 'photo' },
        SG: { face: 'top', x: 32.3, y: 34, on: 'rear', verified: false, basis: 'manual' },
        SH: { face: 'top', x: 67.7, y: 34, on: 'rear', verified: false, basis: 'manual' },
        SW1: { face: 'front', x: 38.8, y: 46.5, verified: false, basis: 'photo' },
        SW2: { face: 'front', x: 46.3, y: 46.5, basis: 'photo' },
        SW3: { face: 'front', x: 53.7, y: 46.5, basis: 'photo' },
        SW4: { face: 'front', x: 61.2, y: 46.5, basis: 'photo' },
        P1: { label: 'S1', face: 'front', x: 33.1, y: 11.9, r: 3.1, basis: 'photo' },
        P2: { label: 'S2', face: 'front', x: 66.9, y: 11.9, r: 3.1, basis: 'photo' },
        SL1: { face: 'top', x: 3.6, y: 25, on: 'side', orient: 'v', len: 7, rot: 24, basis: 'photo' },
        SL2: { face: 'top', x: 96.4, y: 25, on: 'side', orient: 'v', len: 7, rot: -24, basis: 'photo' },
    },
};
