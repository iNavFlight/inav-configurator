'use strict';

// FrSky Horus X10/X10S (Express). Format: index.js.
export default {
    source: 'Front read by eye from a straight product photo of the X10S Express (flyingtech.co.uk) and the photos of an X10S review (oscarliang.com/frsky-horus-x10s), names as printed on the radio. Shoulder: SE/SG outside near the front edge, SF/SH inside near the rear edge, checked on a real X10S, kept from templates.js; the photos show SE/SG about 5 and SF/SH about 8 units farther out. Shoulder depth enlarged for the symbols. Middle knob P2: EdgeTX has a 6-position element there, not verified on the radio.',
    front: {
        height: 89,
        behind: [
            // carrying handle, folded antenna, levers of the shoulder switches, side sliders
            { role: 'part', d: 'M31,-8 L28.7,-6.4 Q27.6,-5.5 27.6,-4 L27,1 H29.6 L29.6,-4.2 Q29.6,-5 30.3,-5.5 L31.5,-6.2 Z', mirror: true },
            { role: 'part', rect: [31, -9, 38, 3.5, 1.5] },
            { role: 'part', rect: [48.2, -8, 3.6, 8.5, 0.5] },
            { role: 'part', d: 'M48.2,-11.5 H55 L97.6,-10 Q98.3,-9 97.6,-7.7 L55,-7 H48.2 Z' },
            { role: 'part', d: 'M12.6,5.4 L8.6,-4.2 L10.6,-5 L14.6,4.4 Z', mirror: true },
            { role: 'part', d: 'M6.2,9 L3.4,2.6 L5.2,1.9 L8.2,8 Z', mirror: true },
            { role: 'part', d: 'M4,12.6 L1.6,14 Q0,17 0,21 L1,22.4 H4 Z', mirror: true },
        ],
        body: 'M26.5,0 H73.5 L75,3 H83 L95,9.5 L97,12.5 L99.7,67 Q99.8,70 97.5,71.6 L81,83.6 Q80.4,84 79.5,84 H77.8 V87 Q77.8,89 75.8,89 H24.2 Q22.2,89 22.2,87 V84 H20.5 Q19.6,84 19,83.6 L2.5,71.6 Q0.2,70 0.3,67 L3,12.5 L5,9.5 L17,3 H25 Z',
        details: [
            { role: 'panel', d: 'M26.5,0 H73.5 L74.6,3 V8 Q74.6,9.6 73,9.6 H27 Q25.4,9.6 25.4,8 V3 Z' },
            { role: 'edge', d: 'M25.4,5.2 H18 L7,10 Q5.6,10.8 5.6,12.5 V49.5 L19,57 H22.2', mirror: true },
            { role: 'panel', rect: [22.2, 52.2, 55.6, 35, 1.6] },
            { role: 'screen', rect: [26.4, 56.4, 47.2, 27, 0.6] },
            { role: 'key', circle: [15.2, 65, 6.8], mirror: true },
            { role: 'key', circle: [15.2, 65, 3.5], mirror: true },
            { role: 'panel', rect: [46.7, 24, 6.6, 17.2, 0.8] },
            { role: 'key', rect: [48.1, 25.2, 3.8, 8.6, 0.6] },
            { role: 'key', rect: [48.1, 35, 3.8, 5, 0.6] },
        ],
        sticks: [{ x: 22.8, y: 31, r: 14.2 }, { x: 77.2, y: 31, r: 14.2 }],
        trims: [
            { name: 'T3', x: 40.2, y: 32, orient: 'v', len: 13 },
            { name: 'T2', x: 59.8, y: 32, orient: 'v', len: 13 },
            { name: 'T4', x: 20.8, y: 48.4, orient: 'h', len: 13 },
            { name: 'T1', x: 79.2, y: 48.4, orient: 'h', len: 13 },
            { name: 'T5', x: 37.6, y: 48, orient: 'h', len: 5 },
            { name: 'T6', x: 62.4, y: 48, orient: 'h', len: 5 },
        ],
    },
    top: {
        depth: 35,
        behind: [],
        body: 'M3,-3.4 V27 Q3,29.5 5,31 L11,35 H89 L95,31 Q97,29.5 97,27 V-3.4 Z',
        details: [
            { role: 'edge', d: 'M17,-0.8 V35', mirror: true },
            { role: 'panel', rect: [26.5, 0, 47, 7, 0.6] },
            { role: 'part', circle: [28.5, 19, 2], mirror: true },
            { role: 'part', rect: [27.5, 17.4, 45, 3.2, 1.6] },
            { role: 'part', circle: [50, 12.4, 2.6] },
            { role: 'part', d: 'M47.8,10.7 H55 L96.8,11.4 V13.4 L55,14.1 H47.8 Z' },
        ],
    },
    controls: {
        SA: { face: 'front', x: 13.6, y: 11.8, basis: 'photo' },
        SB: { face: 'front', x: 20.8, y: 10.2, basis: 'photo' },
        SC: { face: 'front', x: 79.2, y: 10.2, basis: 'photo' },
        SD: { face: 'front', x: 86.4, y: 11.8, basis: 'photo' },
        SE: { face: 'top', x: 12, y: 5.25, basis: 'checked' },
        SF: { face: 'top', x: 22, y: 28, basis: 'checked' },
        SG: { face: 'top', x: 88, y: 5.25, basis: 'checked' },
        SH: { face: 'top', x: 78, y: 28, basis: 'checked' },
        P1: { label: 'S1', face: 'front', x: 40.2, y: 16, r: 3.2, basis: 'photo' },
        P2: { label: '6POS', face: 'front', x: 50, y: 16, basis: 'photo' },
        P3: { label: 'S2', face: 'front', x: 59.8, y: 16, r: 3.2, basis: 'photo' },
        SL1: { label: 'LS', face: 'front', x: 1.6, y: 17.4, orient: 'v', len: 9, basis: 'photo' },
        SL2: { label: 'RS', face: 'front', x: 98.4, y: 17.4, orient: 'v', len: 9, basis: 'photo' },
    },
};
