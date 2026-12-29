'use strict';

// FrSky Horus X12S. Format: index.js.
export default {
    source: 'Front read by eye from the labelled figure of the maker\'s X12S-ISRM manual, checked against the maker\'s front photos (frsky-rc.com); trim and slider names as in that figure and on the ISRM, early units are printed differently (sliders S3/S4). y 0 is the top of the housing, the screen tower stands above it. Shoulder: SG and SH from a photo of the right side with the printed names, SE and SF mirrored, depth about a tenth uncertain; the wheels LS and RS at the rear edge from the rear figure of the manual, their names from EdgeTX. Shoulder depth enlarged for the symbols.',
    front: {
        height: 74.5,
        behind: [
            // levers of the shoulder switches
            { role: 'part', d: 'M11.4,7 L7.2,-2.6 L9.2,-3.6 L13.8,5.8 Z', mirror: true },
            { role: 'part', d: 'M4.8,10.6 L1.7,4.8 L3.6,3.8 L7.2,9.4 Z', mirror: true },
        ],
        body: 'M22.8,0 H77.2 L99,11.8 Q100,12.6 100,14 V59 Q100,61.4 98,62.6 L79.6,73.4 Q78,74.5 76,74.5 H24 Q22,74.5 20.4,73.4 L2,62.6 Q0,61.4 0,59 V14 Q0,12.6 1,11.8 Z',
        details: [
            { role: 'edge', d: 'M24,2.4 L7,11.8 Q5,13 5,15 V58 Q5,60 6.8,61', mirror: true },
            { role: 'edge', d: 'M22.8,10.4 V62.4 Q22.8,65 25.4,65 H50', mirror: true },
            { role: 'part', d: 'M24.6,-22.3 H75.4 Q77,-22.3 77,-20.7 L77.2,10.4 H22.8 L23,-20.7 Q23,-22.3 24.6,-22.3 Z' },
            { role: 'edge', line: [23, -15.4, 77, -15.4] },
            { role: 'screen', rect: [28.4, -14, 43.2, 23, 0.5] },
            { role: 'panel', rect: [45.5, 34.4, 9, 21.4, 0.8] },
            { role: 'key', rect: [46.8, 36, 6.4, 18.2, 0.5] },
            { role: 'edge', line: [46.8, 47.4, 53.2, 47.4] },
            { role: 'key', circle: [13.7, 51.9, 7.1], mirror: true },
            { role: 'key', circle: [13.7, 51.9, 3] },
            { role: 'key', circle: [86.3, 51.9, 3.6] },
            { role: 'edge', d: 'M30.8,60.6 H41 M59,60.6 H69.2' },
        ],
        sticks: [{ x: 19.5, y: 29.4, r: 13.2 }, { x: 80.5, y: 29.4, r: 13.2 }],
        trims: [
            { name: 'T3', x: 37, y: 29.7, orient: 'v', len: 7.6 },
            { name: 'T5', x: 43.8, y: 29.7, orient: 'v', len: 7.6 },
            { name: 'T6', x: 56.2, y: 29.7, orient: 'v', len: 7.6 },
            { name: 'T2', x: 63, y: 29.7, orient: 'v', len: 7.6 },
            { name: 'T4', x: 30.1, y: 46.3, orient: 'h', len: 7.2 },
            { name: 'T1', x: 69.9, y: 46.3, orient: 'h', len: 7.2 },
        ],
    },
    top: {
        depth: 34,
        behind: [],
        body: 'M0.2,-4 V31 Q0.2,34 3.2,34 H96.8 Q99.8,34 99.8,31 V-4 Z',
        details: [
            { role: 'edge', d: 'M22.8,-0.4 V34', mirror: true },
            // top of the screen tower, from the upper edge of its front (drawn with the front face) to the rear
            { role: 'panel', d: 'M23,0 H77 V6 L74,15 H26 L23,6 Z' },
            { role: 'part', rect: [26, 22, 4, 8, 0.8], mirror: true },
            { role: 'part', rect: [24.6, 28, 50.8, 4, 1.6] },
        ],
    },
    controls: {
        SA: { face: 'front', x: 12.7, y: 12.2, basis: 'manual' },
        SB: { face: 'front', x: 17.6, y: 9.1, basis: 'manual' },
        SC: { face: 'front', x: 82.4, y: 9.1, basis: 'manual' },
        SD: { face: 'front', x: 87.3, y: 12.2, basis: 'manual' },
        SE: { face: 'top', x: 5.5, y: 15.3, basis: 'manual' },
        SF: { face: 'top', x: 11.3, y: 20.4, basis: 'manual' },
        SG: { face: 'top', x: 94.5, y: 15.3, basis: 'photo' },
        SH: { face: 'top', x: 88.7, y: 20.4, basis: 'photo' },
        P1: { label: 'S1', face: 'front', x: 37.1, y: 19.4, r: 3, basis: 'manual' },
        P2: { label: '6POS', face: 'front', x: 50, y: 19.4, basis: 'manual' },
        P3: { label: 'S2', face: 'front', x: 62.9, y: 19.4, r: 3, basis: 'manual' },
        SL1: { label: 'LS', face: 'top', x: 10.6, y: 34, on: 'rear', form: 'wheel', size: [9.4, 3.4], basis: 'manual' },
        SL2: { label: 'RS', face: 'top', x: 89.4, y: 34, on: 'rear', form: 'wheel', size: [9.4, 3.4], basis: 'manual' },
        SL3: { label: 'L1', face: 'front', x: 40.4, y: 44.4, orient: 'v', len: 18, basis: 'manual' },
        SL4: { label: 'L2', face: 'front', x: 59.6, y: 44.4, orient: 'v', len: 18, basis: 'manual' },
    },
};
