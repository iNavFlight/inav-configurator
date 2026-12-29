'use strict';

// FrSky Taranis X7/X7S (Access). Format: index.js.
export default {
    source: 'Front read by eye from the labelled figure of the maker\'s X7/X7S ACCESS manual, checked against the maker\'s front photos of the Q X7 and the X7 ACCESS (frsky-rc.com); names from the same figure. Shoulder: SF and SH across from the manual figure, their depth from a photo of the X7S from above (oscarliang.com), about a tenth of the depth uncertain. Shoulder depth enlarged for the symbols.',
    front: {
        height: 83.2,
        behind: [
            // carrying handle, folded antenna, levers of SF and SH
            { role: 'part', rect: [26.7, -2.4, 46.6, 4, 1.6] },
            { role: 'part', rect: [46.4, -5, 7.2, 6, 0.6] },
            { role: 'part', d: 'M47.6,-10.2 H55 L100.4,-9.3 Q101.4,-9.2 101.4,-8.2 Q101.4,-7.1 100.4,-7 L55,-5.6 H47.6 Z' },
            { role: 'part', d: 'M9.2,7 L4.9,-3.4 L7,-4.4 L11.6,6 Z', mirror: true },
            { role: 'part', d: 'M7.6,10 L6.6,7.4 L13.2,4.2 L15,7 Z', mirror: true },
        ],
        body: 'M39,0 H61 L74.6,0.6 L86.2,6.1 L94.6,10.4 Q100,13.4 100,19.4 V63 Q100,67 96.5,69.4 L78.8,81 L76.8,83.2 H23.2 L21.2,81 L3.5,69.4 Q0,67 0,63 V19.4 Q0,13.4 5.4,10.4 L13.8,6.1 L25.4,0.6 Z',
        details: [
            { role: 'edge', d: 'M0.2,23.2 L13.8,16.8 V71 L0.2,60.2', mirror: true },
            { role: 'edge', d: 'M25.4,0.6 V78.4 H50', mirror: true },
            { role: 'edge', d: 'M25.4,78.4 L21.2,81', mirror: true },
            { role: 'panel', rect: [5.4, 7.2, 16.4, 8.6, 4.3], rot: -26, mirror: true },
            { role: 'edge', d: 'M25.4,54.6 H50', mirror: true },
            { role: 'panel', d: 'M43.9,15.4 C43.9,7.4 56.1,7.4 56.1,15.4 Q56,17.6 55.4,19 L53.4,26.4 Q52.6,29.4 50,29.4 Q47.4,29.4 46.6,26.4 L44.6,19 Q44,17.6 43.9,15.4 Z' },
            { role: 'edge', d: 'M47.2,13.5 H52.8 M46.4,15.5 H53.6 M47.2,17.5 H52.8' },
            { role: 'key', circle: [50, 25.8, 2.1] },
            { role: 'key', rect: [47.8, 31.4, 4.4, 9, 0.8] },
            { role: 'screen', rect: [32.8, 57.7, 34.4, 18.1, 0.4] },
            { role: 'key', circle: [21.8, 64.6, 7.5] },
            { role: 'edge', d: 'M14.3,64.6 H18.8 M24.8,64.6 H29.3' },
            { role: 'key', circle: [21.8, 64.6, 3] },
            { role: 'key', circle: [78.2, 64.6, 7.3] },
            { role: 'key', circle: [78.2, 64.6, 4.6] },
        ],
        sticks: [{ x: 23.1, y: 32.4, r: 14.8 }, { x: 76.9, y: 32.4, r: 14.8 }],
        trims: [
            { x: 42.6, y: 34.8, orient: 'v', len: 14.6 },
            { x: 57.4, y: 34.8, orient: 'v', len: 14.6 },
            { x: 35, y: 50.3, orient: 'h', len: 12.6 },
            { x: 65, y: 50.3, orient: 'h', len: 12.6 },
        ],
    },
    top: {
        depth: 33,
        behind: [],
        body: 'M0.6,-5 V14 L6,27 L25,33 H75 L94,27 L99.4,14 V-5 Z',
        details: [
            { role: 'edge', d: 'M1,8 H26 L30,3.4 H37', mirror: true },
            { role: 'edge', d: 'M37,3.4 L40,14 V33', mirror: true },
            { role: 'key', circle: [30, 19.4, 1.8], mirror: true },
            { role: 'part', circle: [28.6, 28.6, 1.9], mirror: true },
            { role: 'part', rect: [27.4, 27, 45.2, 3.2, 1.6] },
            { role: 'part', circle: [50, 16, 3] },
            { role: 'part', d: 'M47.8,14.2 H55 L98,14.9 V17.1 L55,17.8 H47.8 Z' },
        ],
    },
    controls: {
        SA: { face: 'front', x: 9.7, y: 12.3, basis: 'manual' },
        SB: { face: 'front', x: 16.5, y: 9, basis: 'manual' },
        SC: { face: 'front', x: 83.5, y: 9, basis: 'manual' },
        SD: { face: 'front', x: 90.3, y: 12.3, basis: 'manual' },
        SF: { face: 'top', x: 10.3, y: 19.8, basis: 'photo' },
        SH: { face: 'top', x: 89.7, y: 19.8, basis: 'photo' },
        P1: { label: 'S1', face: 'front', x: 32.2, y: 10.1, r: 3, basis: 'manual' },
        P2: { label: 'S2', face: 'front', x: 67.8, y: 10.1, r: 3, basis: 'manual' },
    },
};
