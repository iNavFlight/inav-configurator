'use strict';

// FrSky Tandem X18/X18S/X18SE/X18R/X18RS. Format: index.js.
export default {
    source: 'Front read by eye from the maker\'s straight product photo of the X18RS (frsky-rc.com), the other versions compared with it; names as printed on the radio and in the labelled figures of the X18 and X18RS manuals. Shoulder from the straight figure from above in the Ethos User Manual 1.6.2, SI and SJ from its back figure (SWI, SWJ), mirrored to the pilot\'s view. Assumed: the numbering of SW1 to SW6. Shoulder depth enlarged for the symbols.',
    front: {
        height: 74.5,
        behind: [
            // carrying bar, levers of the shoulder switches, feet
            { role: 'part', d: 'M11,-3.4 H89 L91,-1.4 V2.2 L88.6,4.6 H11.4 L9,2.2 V-1.4 Z' },
            { role: 'part', d: 'M11.8,3 L12.4,-4 L14.6,-4 L13.8,3 Z', mirror: true },
            { role: 'part', d: 'M11,3.4 L9.6,-2.6 L11.8,-3.2 L12.9,3 Z', mirror: true },
            { role: 'part', rect: [32, 73.4, 5, 2.2, 0.4], mirror: true },
        ],
        body: 'M21.8,0 H78.2 L84,1.9 L92.4,4 Q97.6,6 98.8,10 Q99.4,12 99.4,15 L100,29.6 V61.6 Q99.6,68 94.6,70.8 Q92,72.4 88,73 L78,74.5 H22 L12,73 Q8,72.4 5.4,70.8 Q0.4,68 0,61.6 V29.6 L0.6,15 Q0.6,12 1.2,10 Q2.4,6 7.6,4 L16,1.9 Z',
        details: [
            // faceted corner with the front levers
            { role: 'edge', d: 'M2.6,7.8 Q4.4,11.4 9.2,10.4 L21.4,8 Q24,7.4 23.8,5', mirror: true },
            { role: 'panel', circle: [18.9, 28.9, 14.2], mirror: true },
            // screen tower
            { role: 'part', d: 'M28.2,-22.6 H71.8 Q74.8,-22.6 75.4,-19.4 L78.2,0 L75.6,11 Q75,13.4 72.6,13.4 H27.4 Q25,13.4 24.4,11 L21.8,0 L24.6,-19.4 Q25.2,-22.6 28.2,-22.6 Z' },
            { role: 'panel', rect: [26.4, -20.2, 47.2, 32.2, 1.8] },
            { role: 'screen', rect: [30.8, -15.6, 38.4, 23.2, 0.5] },
            { role: 'edge', d: 'M45,28.4 Q45.4,23.8 50,23.8 Q54.6,23.8 55,28.4 L53.2,38.4 Q52.4,41 50,41 Q47.6,41 46.8,38.4 Z' },
            { role: 'key', circle: [50, 29, 3.6] },
            { role: 'key', circle: [50, 37.7, 2.8] },
            { role: 'edge', line: [50, 34.9, 50, 40.5] },
            { role: 'edge', d: 'M45.4,46.2 H54.6 M45.4,47.6 H54.6 M45.4,49 H54.6' },
            { role: 'edge', circle: [23.5, 59.1, 7.9], mirror: true },
            { role: 'key', circle: [23.5, 59.1, 6.8], mirror: true },
            { role: 'key', circle: [23.5, 59.1, 3.3], mirror: true },
        ],
        sticks: [{ x: 18.9, y: 28.9, r: 12.1 }, { x: 81.1, y: 28.9, r: 12.1 }],
        trims: [
            { name: 'T3', x: 38.8, y: 28.6, orient: 'v', len: 5.6 },
            { name: 'T2', x: 61.2, y: 28.6, orient: 'v', len: 5.6 },
            { name: 'T4', x: 18, y: 47.2, orient: 'h', len: 5.6 },
            { name: 'T5', x: 35.8, y: 46.3, orient: 'h', len: 5.6 },
            { name: 'T6', x: 64.2, y: 46.3, orient: 'h', len: 5.6 },
            { name: 'T1', x: 82, y: 47.2, orient: 'h', len: 5.6 },
        ],
    },
    top: {
        depth: 34,
        behind: [
            // carrying bar
            { role: 'part', d: 'M31,32 L16.6,38.6 Q16.2,39 16.2,40 V43.6 Q16.2,45.6 18.2,45.6 H81.8 Q83.8,45.6 83.8,43.6 V40 Q83.8,39 83.4,38.6 L69,32 H66 L74.6,38 V40.6 H25.4 V38 L34,32 Z' },
        ],
        body: 'M0.4,-4 V17 Q0.6,27 7.4,31.4 Q11.6,34 18,34 H82 Q88.4,34 92.6,31.4 Q99.4,27 99.6,17 V-4 Z',
        details: [
            { role: 'edge', d: 'M0.6,13.4 H22', mirror: true },
            { role: 'edge', d: 'M2.6,4.6 Q4.6,7.2 9,7.2 H20.6 L23,5', mirror: true },
            // top of the screen tower, port strip behind it
            { role: 'panel', d: 'M24.4,0 L21.8,14 L23.4,23.6 L24.8,25 H75.2 L76.6,23.6 L78.2,14 L75.6,0 Z' },
            { role: 'panel', d: 'M26,22.6 L28,14.4 H72 L74,22.6 Z' },
            { role: 'part', circle: [32.4, 18.4, 2.2], mirror: true },
            { role: 'edge', circle: [38, 18.4, 1.4], mirror: true },
            { role: 'edge', rect: [46.4, 17.4, 7.2, 2, 0.3] },
        ],
    },
    controls: {
        SA: { face: 'front', x: 8, y: 7.7, basis: 'photo' },
        SB: { face: 'front', x: 17.5, y: 4.7, basis: 'photo' },
        SC: { face: 'front', x: 82.5, y: 4.7, basis: 'photo' },
        SD: { face: 'front', x: 92, y: 7.7, basis: 'photo' },
        SE: { face: 'top', x: 11.4, y: 11.2, basis: 'manual' },
        SF: { face: 'top', x: 13.3, y: 26.2, basis: 'manual' },
        SG: { face: 'top', x: 88.6, y: 11.2, basis: 'manual' },
        SH: { face: 'top', x: 86.7, y: 26.2, basis: 'manual' },
        SI: { face: 'top', x: 35, y: 34, on: 'rear', basis: 'manual' },
        SJ: { face: 'top', x: 65, y: 34, on: 'rear', basis: 'manual' },
        SW1: { face: 'front', x: 37.2, y: 54.5, verified: false, basis: 'photo' },
        SW2: { face: 'front', x: 39.8, y: 59, basis: 'photo' },
        SW3: { face: 'front', x: 37.2, y: 63.6, basis: 'photo' },
        SW4: { face: 'front', x: 62.8, y: 54.5, verified: false, basis: 'photo' },
        SW5: { face: 'front', x: 60.2, y: 59, basis: 'photo' },
        SW6: { face: 'front', x: 62.8, y: 63.6, basis: 'photo' },
        P1: { label: 'S1', face: 'front', x: 39.8, y: 17.1, r: 2.8, basis: 'photo' },
        P2: { label: 'S2', face: 'front', x: 60.2, y: 17.1, r: 2.8, basis: 'photo' },
        SL1: { face: 'top', x: 1.6, y: 23.5, on: 'side', orient: 'v', len: 6, basis: 'manual' },
        SL2: { face: 'top', x: 98.4, y: 23.5, on: 'side', orient: 'v', len: 6, basis: 'manual' },
    },
};
