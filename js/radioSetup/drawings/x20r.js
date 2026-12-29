'use strict';

// FrSky Tandem X20R/X20RS. Format: index.js.
export default {
    source: 'Front read by eye from the maker\'s straight product photo of the X20R (frsky-rc.com); lever names and types from the X20R/X20RS manual, S1, S2 and the trims as printed on the radio, SI and SJ from the back figure (SWI, SWJ), mirrored to the pilot\'s view. Shoulder from the perspective figure of the manual and the X20 of the same case family, depth of SE to SH about a tenth uncertain. Assumed: the numbering of SW1 to SW6. Shoulder depth enlarged for the symbols.',
    front: {
        height: 73.7,
        behind: [
            // carrying bar, levers of the shoulder switches, feet
            { role: 'part', d: 'M13.6,-2.8 H86.4 L89.6,0.6 V5 H10.4 V0.6 Z' },
            { role: 'part', d: 'M12,3 L8.6,-5.6 L10.8,-6.5 L14.2,2 Z', mirror: true },
            { role: 'part', d: 'M8.1,5.4 L5.9,0 L8,-1 L9.8,4.6 Z', mirror: true },
            { role: 'part', rect: [21.6, 72.4, 5, 2.6, 0.4], mirror: true },
        ],
        body: 'M20.7,0 H79.3 L85,2.6 L91,5.2 L96,7.2 Q98,8.2 98.6,10 L99.6,13.2 L100,23.2 V65 Q99.8,73.4 91.4,73.7 H8.6 Q0.2,73.4 0,65 V23.2 L0.4,13.2 L1.4,10 Q2,8.2 4,7.2 L9,5.2 L15,2.6 Z',
        details: [
            // raised corner with the front levers
            { role: 'edge', d: 'M1.8,9.8 L3.2,13.4 Q4,15 6.2,14.5 L18,10.8 Q20,10 19.5,7.8 L18.5,3.8 Q18,2.4 15.8,2.5', mirror: true },
            { role: 'edge', d: 'M2,15.6 V64 Q2.2,71.4 9.4,71.6 H32', mirror: true },
            { role: 'edge', line: [21.8, 46.4, 21.8, 71.6], mirror: true },
            // screen tower with its frame
            { role: 'part', d: 'M23,-25.8 H77 Q79.5,-25.8 79.5,-23.2 L78.8,15.4 H21.2 L20.5,-23.2 Q20.5,-25.8 23,-25.8 Z' },
            { role: 'edge', d: 'M22.4,15.4 L21.6,-22.8 Q21.6,-24.8 23.6,-24.8 H50', mirror: true },
            { role: 'screen', rect: [26.6, -19.6, 46.8, 27.5, 0.5] },
            { role: 'panel', d: 'M50,26 Q54.9,26 54.9,30.8 L53.3,38.6 Q52.8,42.6 50,42.6 Q47.2,42.6 46.7,38.6 L45.1,30.8 Q45.1,26 50,26 Z' },
            { role: 'key', circle: [50, 30.8, 3.5] },
            { role: 'key', circle: [50, 38.8, 2.7] },
            { role: 'edge', line: [50, 36.1, 50, 41.5] },
            { role: 'panel', rect: [43.9, 47.2, 12.2, 5, 0.6] },
            { role: 'edge', d: 'M46,48.8 H54 M46,50.6 H54' },
            { role: 'panel', circle: [24.4, 61.7, 7.8], mirror: true },
            { role: 'key', circle: [24.4, 61.7, 6.6], mirror: true },
            { role: 'key', circle: [24.4, 61.7, 3.3], mirror: true },
        ],
        sticks: [{ x: 18.2, y: 31.3, r: 14.7 }, { x: 81.8, y: 31.3, r: 14.7 }],
        trims: [
            { name: 'T3', x: 39, y: 31.2, orient: 'v', len: 10 },
            { name: 'T2', x: 61, y: 31.2, orient: 'v', len: 10 },
            { name: 'T4', x: 18, y: 50.2, orient: 'h', len: 9.6 },
            { name: 'T5', x: 36.3, y: 46.8, orient: 'h', len: 8.8 },
            { name: 'T6', x: 63.7, y: 46.8, orient: 'h', len: 8.8 },
            { name: 'T1', x: 82, y: 50.2, orient: 'h', len: 9.6 },
        ],
    },
    top: {
        depth: 34,
        behind: [
            // carrying bar
            { role: 'part', d: 'M25,33 L11,40 Q10.4,40.4 10.4,41.4 V44 Q10.4,45.6 12,45.6 H88 Q89.6,45.6 89.6,44 V41.4 Q89.6,40.4 89,40 L75,33 H68 L73.4,38 V41 H26.6 V38 L32,33 Z' },
        ],
        body: 'M0.4,-4 V19 Q0.6,24 3.6,27 L8,31.6 Q10.4,34 14,34 H86 Q89.6,34 92,31.6 L96.4,27 Q99.4,24 99.6,19 V-4 Z',
        details: [
            { role: 'edge', d: 'M0.6,8.6 L6,10 L20.2,5.4', mirror: true },
            { role: 'edge', line: [21, 18, 21, 34], mirror: true },
            // top of the screen tower
            { role: 'part', d: 'M20.5,0 H79.5 V17 Q79.5,18.6 77.9,18.6 H22.1 Q20.5,18.6 20.5,17 Z' },
            { role: 'panel', rect: [32.4, 21.8, 35.2, 8.6, 0.8] },
            { role: 'part', circle: [26.6, 26, 3.4], mirror: true },
        ],
    },
    controls: {
        SA: { face: 'front', x: 5.6, y: 10.5, basis: 'photo' },
        SB: { face: 'front', x: 14.7, y: 6.8, basis: 'photo' },
        SC: { face: 'front', x: 85.3, y: 6.8, basis: 'photo' },
        SD: { face: 'front', x: 94.4, y: 10.5, basis: 'photo' },
        SE: { face: 'top', x: 8.7, y: 13.6, basis: 'manual' },
        SF: { face: 'top', x: 12.7, y: 27.2, basis: 'manual' },
        SG: { face: 'top', x: 91.3, y: 13.6, basis: 'manual' },
        SH: { face: 'top', x: 87.3, y: 27.2, basis: 'manual' },
        SI: { face: 'top', x: 33, y: 34, on: 'rear', basis: 'manual' },
        SJ: { face: 'top', x: 67, y: 34, on: 'rear', basis: 'manual' },
        SW1: { face: 'front', x: 37, y: 57.1, verified: false, basis: 'photo' },
        SW2: { face: 'front', x: 39.4, y: 61.6, basis: 'photo' },
        SW3: { face: 'front', x: 37, y: 66, basis: 'photo' },
        SW4: { face: 'front', x: 63, y: 57.1, verified: false, basis: 'photo' },
        SW5: { face: 'front', x: 60.6, y: 61.6, basis: 'photo' },
        SW6: { face: 'front', x: 63, y: 66, basis: 'photo' },
        P1: { label: 'S1', face: 'front', x: 39.7, y: 19.9, r: 2.7, basis: 'photo' },
        P2: { label: 'S2', face: 'front', x: 60.3, y: 19.9, r: 2.7, basis: 'photo' },
        SL1: { face: 'front', x: -0.6, y: 16.5, on: 'side', orient: 'v', len: 8, basis: 'photo' },
        SL2: { face: 'front', x: 100.6, y: 16.5, on: 'side', orient: 'v', len: 8, basis: 'photo' },
        SL3: { label: 'S3', face: 'front', x: 50, y: 62.6, orient: 'v', len: 14.8, basis: 'photo' },
    },
};
