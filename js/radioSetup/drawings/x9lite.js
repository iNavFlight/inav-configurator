'use strict';

// FrSky Taranis X9 Lite. Format: index.js.
export default {
    source: 'Front read by eye from the labelled figure of the maker\'s X9 Lite manual, checked against the maker\'s front photo (frsky-rc.com); names from the same figure. Shoulder: SD and SE across from the manual figure, depth from the maker\'s photo of the right side, the left side mirrored. Antenna shortened on the shoulder, shoulder depth enlarged for the symbols.',
    front: {
        height: 94.7,
        behind: [
            // carrying handle, folded antenna, levers of SD and SE, feet
            { role: 'part', d: 'M22,8 V1.4 Q22,-1.2 24.6,-1.2 H75.4 Q78,-1.2 78,1.4 V8 H75 V2 H25 V8 Z' },
            { role: 'part', rect: [45.8, -6.2, 8.4, 8, 0.6] },
            { role: 'part', d: 'M52.9,-11.9 L4,-11.4 Q1.4,-11.2 1.4,-9.1 Q1.4,-7 4,-6.8 L48,-6 H52.9 Z' },
            { role: 'part', d: 'M6,8.4 L3,1.6 L5.2,0.5 L8.6,7.4 Z', mirror: true },
            { role: 'part', d: 'M4.4,11.6 L3.6,9 L10.4,5.4 L12.4,8.6 Z', mirror: true },
            { role: 'part', rect: [11.4, 90, 8.2, 5.6, 0.8], mirror: true },
        ],
        body: 'M50,0 Q58,0 64.3,0.9 L66.5,4.1 L85.5,6.6 Q90.4,7.6 93.2,10.2 Q98,12.2 98.3,16.5 L98.5,25.7 L100,28.7 V50.5 L99.1,74.3 L98.5,81.1 L97.3,83.6 L96.9,88.8 Q95.6,94.5 89.3,94.5 H10.7 Q4.4,94.5 3.1,88.8 L2.7,83.6 L1.5,81.1 L0.9,74.3 L0,50.5 V28.7 L1.5,25.7 L1.7,16.5 Q2,12.2 6.8,10.2 Q9.6,7.6 14.5,6.6 L33.5,4.1 L35.7,0.9 Q42,0 50,0 Z',
        details: [
            { role: 'panel', d: 'M5.8,17.3 Q6,11.8 10,10.4 L31,6.8 L32.6,17.3 Z', mirror: true },
            { role: 'edge', d: 'M8.4,25.6 L2.6,28.4 V45.2 L5,45.6 V58.6 Q5,61 7.4,61 H50', mirror: true },
            { role: 'edge', d: 'M50,53.2 H37.9 L36.2,61', mirror: true },
            { role: 'edge', d: 'M33.5,4.1 L32.8,6.2 Q32.6,16 39,22.4 Q43.6,27.2 50,27.2', mirror: true },
            { role: 'edge', circle: [50, 16.6, 6.3] },
            { role: 'edge', d: 'M47.2,14.6 H52.8 M46.4,16.6 H53.6 M47.2,18.6 H52.8' },
            { role: 'edge', d: 'M42,32.2 H45 M42,34.6 H45', mirror: true },
            { role: 'key', circle: [50, 33, 5] },
            { role: 'key', circle: [50, 33, 2.7] },
            { role: 'panel', rect: [46.3, 40.2, 7.4, 10.6, 0.8] },
            { role: 'key', rect: [48.2, 41.4, 3.6, 8.4, 0.6] },
            { role: 'panel', rect: [13.8, 63, 7.6, 23.6, 0.8], mirror: true },
            { role: 'key', rect: [15.3, 66.1, 4.8, 3.2, 1.6] },
            { role: 'key', rect: [15.3, 73, 4.8, 3.2, 1.6] },
            { role: 'key', rect: [15.3, 80, 4.8, 3.2, 1.6] },
            { role: 'key', rect: [79.2, 67.4, 6.4, 14.4, 0.6] },
            { role: 'edge', d: 'M81.3,67.4 V81.8 M83.5,67.4 V81.8' },
            { role: 'panel', rect: [25.5, 61.6, 49, 27.8, 2] },
            { role: 'screen', rect: [29.5, 65.7, 41, 21.3, 0.6] },
        ],
        sticks: [{ x: 23.5, y: 36.4, r: 17.2 }, { x: 76.5, y: 36.4, r: 17.2 }],
        trims: [
            { x: 41.8, y: 41.5, orient: 'v', len: 14.4 },
            { x: 58.2, y: 41.5, orient: 'v', len: 14.4 },
            { x: 24.8, y: 56.6, orient: 'h', len: 15 },
            { x: 75.2, y: 56.6, orient: 'h', len: 15 },
        ],
    },
    top: {
        depth: 33,
        behind: [],
        body: 'M1.6,-5 V24 Q1.8,31 9,32 L34,33 H66 L91,32 Q98.2,31 98.4,24 V-5 Z',
        details: [
            { role: 'edge', d: 'M34.6,-0.8 L36.4,15 L34.6,33', mirror: true },
            { role: 'edge', d: 'M1.6,15 H36.4', mirror: true },
            { role: 'part', circle: [23.4, 27.4, 1.9], mirror: true },
            { role: 'part', rect: [22, 25.8, 56, 3.2, 1.6] },
            { role: 'part', circle: [50, 12.6, 3.4] },
            { role: 'part', d: 'M52.6,10.6 L20,11 Q18.4,11.2 18.4,12.6 Q18.4,14 20,14.2 L52.6,14.6 Z' },
        ],
    },
    controls: {
        SA: { face: 'front', x: 17, y: 13.1, basis: 'manual' },
        SB: { face: 'front', x: 26.4, y: 12.6, basis: 'manual' },
        SC: { face: 'front', x: 83.4, y: 12.7, basis: 'manual' },
        SD: { face: 'top', x: 8.1, y: 9.9, basis: 'photo' },
        SE: { face: 'top', x: 91.9, y: 9.9, basis: 'photo' },
        P1: { label: 'S1', face: 'front', x: 73.2, y: 11.9, r: 3.8, basis: 'manual' },
    },
};
