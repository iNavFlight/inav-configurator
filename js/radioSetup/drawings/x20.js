'use strict';

// FrSky Tandem X20/X20S/X20 HD. Format: index.js.
export default {
    source: 'Front read by eye from the maker\'s straight product photo of the X20 (frsky-rc.com); lever names and types from the X20 HD manual and the labelled figures of the Ethos User Manual 1.6.2, S1, S2 and the trims as printed on the radio. Shoulder from a photo straight from above (oscarliang.com), SI and SJ from the back figure (SWI, SWJ), mirrored to the pilot\'s view. Assumed: the numbering of SW1 to SW6. Screen tower shortened by 1.6 units, shoulder depth enlarged for the symbols.',
    front: {
        height: 71.4,
        behind: [
            // levers of the shoulder switches, feet
            { role: 'part', d: 'M15.2,3 L11.7,-5.7 L13.3,-6.4 L17,2.4 Z', mirror: true },
            { role: 'part', d: 'M7.8,6 L6.2,0 L7.9,-0.5 L9.7,5 Z', mirror: true },
            { role: 'part', rect: [25, 70, 5, 2.6, 0.4], mirror: true },
        ],
        body: 'M20.5,0 H79.5 L82.5,1.6 L91,4.9 L97.6,8 Q99.4,9 99.7,11.9 L100,17.4 V55.4 Q99.8,62.6 95,64.9 L79.4,70.9 Q78,71.4 76,71.4 H24 Q22,71.4 20.6,70.9 L5,64.9 Q0.2,62.6 0,55.4 V17.4 L0.3,11.9 Q0.6,9 2.4,8 L9,4.9 L17.5,1.6 Z',
        details: [
            // raised corner with the front levers
            { role: 'edge', d: 'M0.4,12.6 Q2,15.8 6.4,14.4 L17,10 Q19.4,8.8 19,5.6 Q18.4,2.8 15.6,2.6', mirror: true },
            { role: 'edge', line: [21.6, 45.4, 21.6, 71], mirror: true },
            // screen tower
            { role: 'part', d: 'M21.9,-25.6 H78.1 Q79.9,-25.6 79.9,-23.8 L78.8,14.2 H21.2 L20.1,-23.8 Q20.1,-25.6 21.9,-25.6 Z' },
            { role: 'screen', rect: [26.2, -20.8, 47.6, 27.9, 0.5] },
            { role: 'panel', d: 'M50,24.9 Q54.9,24.9 54.9,29.7 L53.3,37.8 Q52.8,41.2 50,41.2 Q47.2,41.2 46.7,37.8 L45.1,29.7 Q45.1,24.9 50,24.9 Z' },
            { role: 'key', circle: [50, 29.7, 3.6] },
            { role: 'key', circle: [50, 38, 2.6] },
            { role: 'edge', line: [50, 35.4, 50, 40.6] },
            { role: 'edge', d: 'M43.4,45.8 H56.6 M43.4,47.3 H56.6 M43.4,48.8 H56.6' },
            { role: 'panel', circle: [24.2, 59, 8.4], mirror: true },
            { role: 'key', circle: [24.2, 59, 6.6], mirror: true },
            { role: 'key', circle: [24.2, 59, 3.3], mirror: true },
        ],
        sticks: [{ x: 18, y: 30.5, r: 14.6 }, { x: 82, y: 30.5, r: 14.6 }],
        trims: [
            { name: 'T3', x: 39, y: 33.4, orient: 'v', len: 13.6 },
            { name: 'T2', x: 61, y: 33.4, orient: 'v', len: 13.6 },
            { name: 'T4', x: 34, y: 47.2, orient: 'h', len: 11.6 },
            { name: 'T1', x: 66, y: 47.2, orient: 'h', len: 11.6 },
        ],
    },
    top: {
        depth: 34,
        behind: [
            // carrying bar
            { role: 'part', d: 'M25,33 L16.4,40 Q16,40.4 16,41.4 V44 Q16,45.6 17.6,45.6 H82.4 Q84,45.6 84,44 V41.4 Q84,40.4 83.6,40 L75,33 H69 L74.6,38 V41.4 H25.4 V38 L31,33 Z' },
        ],
        body: 'M0.4,-4 V16.6 Q0.6,20 3,22.6 L9.4,30.6 Q12,34 16,34 H84 Q88,34 90.6,30.6 L97,22.6 Q99.4,20 99.6,16.6 V-4 Z',
        details: [
            { role: 'edge', d: 'M0.6,8.6 L6,10 L20.2,5.4', mirror: true },
            { role: 'edge', line: [21, 18, 21, 34], mirror: true },
            // top of the screen tower
            { role: 'part', d: 'M20.2,0 H79.8 V17 Q79.8,18.6 78.2,18.6 H21.8 Q20.2,18.6 20.2,17 Z' },
            { role: 'panel', rect: [31.6, 21.8, 36.8, 8.6, 0.8] },
            { role: 'part', circle: [26, 26, 3.2], mirror: true },
        ],
    },
    controls: {
        SA: { face: 'front', x: 4.9, y: 9.7, basis: 'photo' },
        SB: { face: 'front', x: 13.7, y: 5.5, basis: 'photo' },
        SC: { face: 'front', x: 86.3, y: 5.5, basis: 'photo' },
        SD: { face: 'front', x: 95.1, y: 9.7, basis: 'photo' },
        SE: { face: 'top', x: 8.7, y: 16.7, basis: 'photo' },
        SF: { face: 'top', x: 16, y: 30, basis: 'photo' },
        SG: { face: 'top', x: 91.3, y: 16.7, basis: 'photo' },
        SH: { face: 'top', x: 84, y: 30, basis: 'photo' },
        SI: { face: 'top', x: 32.6, y: 34, on: 'rear', basis: 'manual' },
        SJ: { face: 'top', x: 67.4, y: 34, on: 'rear', basis: 'manual' },
        SW1: { face: 'front', x: 36.9, y: 54.3, verified: false, basis: 'photo' },
        SW2: { face: 'front', x: 39.4, y: 58.8, basis: 'photo' },
        SW3: { face: 'front', x: 36.9, y: 63.3, basis: 'photo' },
        SW4: { face: 'front', x: 63.1, y: 54.3, verified: false, basis: 'photo' },
        SW5: { face: 'front', x: 60.6, y: 58.8, basis: 'photo' },
        SW6: { face: 'front', x: 63.1, y: 63.3, basis: 'photo' },
        P1: { label: 'S1', face: 'front', x: 38, y: 18.7, r: 2.8, basis: 'photo' },
        P2: { label: 'S2', face: 'front', x: 62, y: 18.7, r: 2.8, basis: 'photo' },
        SL1: { face: 'front', x: -0.8, y: 16.5, on: 'side', orient: 'v', len: 7.4, basis: 'photo' },
        SL2: { face: 'front', x: 100.8, y: 16.5, on: 'side', orient: 'v', len: 7.4, basis: 'photo' },
        SL3: { label: 'S3', face: 'front', x: 50, y: 59.7, orient: 'v', len: 15, basis: 'photo' },
    },
};
