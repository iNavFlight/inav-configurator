'use strict';

// HelloRadioSky V14 / V14LCD. Format: index.js.
export default {
    source: 'Front read by eye from the maker\'s straight product photo of the V14MAXR9 (helloradiosky.com), layout as in the figure of the V14 manual. Shoulder with SE and SF from a photo of the V14 Max from above (oscarliang.com), names printed there. S1 = P1 and S2 = P2 after the EdgeTX labels (util/hw_defs/legacy_names.py). Same housing for the V14LCD assumed. Shoulder depth enlarged for the symbols.',
    front: {
        height: 74.3,
        behind: [
            { role: 'part', d: 'M44.6,1 L44.2,-1 L44.9,-5 V-9 Q44.6,-12.8 40.6,-13.1 L24.6,-11.4 Q23,-11.4 23,-12.8 V-15 L25.2,-17.2 Q37,-19.8 50,-19.8 Q63,-19.8 74.8,-17.2 L77,-15 V-12.8 Q77,-11.4 75.4,-11.4 L59.4,-13.1 Q55.4,-12.8 55.1,-9 V-5 L55.8,-1 L55.4,1 Z' },
            { role: 'part', rect: [47.2, -7.2, 5.6, 8.4, 0.8] },
            { role: 'part', d: 'M8.4,4.6 L6.4,-1.8 L8.5,-2.6 L9.9,4 Z', mirror: true },
            { role: 'part', d: 'M7,6.4 L8,3.4 H11 L12.8,5.6 Z', mirror: true },
        ],
        body: 'M37,0.2 H63 Q64.6,0.4 65.6,1.6 Q67,2.9 69.4,3 L78,3.4 L89,5 Q96,6.6 98.6,11 Q99.5,13 99.6,20 L100,40 L99.8,60 Q98.8,65.6 94.6,69 L86,73.6 Q84.6,74.3 83,74.3 H17 Q15.4,74.3 14,73.6 L5.4,69 Q1.2,65.6 0.2,60 L0,40 L0.4,20 Q0.5,13 1.4,11 Q4,6.6 11,5 L22,3.4 L30.6,3 Q33,2.9 34.4,1.6 Q35.4,0.4 37,0.2 Z',
        details: [
            { role: 'edge', d: 'M50,5.2 H24 M2.2,17 L1.8,40 L2.2,57 Q3,63 7.4,66.8', mirror: true },
            { role: 'edge', line: [45.4, 13.4, 54.6, 13.4] },
            { role: 'edge', line: [44.4, 14.9, 55.6, 14.9] },
            { role: 'edge', line: [45.4, 16.4, 54.6, 16.4] },
            { role: 'key', rect: [42.9, 22.5, 14.2, 4.8, 2.3] },
            { role: 'key', rect: [47, 29.9, 6, 10, 1.8] },
            { role: 'key', rect: [48.5, 31.3, 3, 7.4, 0.6] },
            { role: 'key', rect: [4.8, 43.4, 10.2, 4.6, 1.9], rot: 11, mirror: true },
            { role: 'panel', d: 'M50,46.4 H66.4 Q67.8,46.6 68.4,47.8 L69.6,49.6 Q70.6,50.8 73,50.8 L92.6,49.2 Q94,49.2 94,50.6 V62 Q93.4,66.4 90.6,68.4 L84.6,71.8 H15.4 L9.4,68.4 Q6.6,66.4 6,62 V50.6 Q6,49.2 7.4,49.2 L27,50.8 Q29.4,50.8 30.4,49.6 L31.6,47.8 Q32.2,46.6 33.6,46.4 Z' },
            { role: 'panel', rect: [32.4, 48.8, 35.2, 21.6, 1.6] },
            { role: 'screen', rect: [34.4, 50.8, 31.2, 15.6, 0.6] },
            { role: 'key', rect: [15.4, 53.4, 7.8, 4, 1.8] },
            { role: 'key', rect: [15.4, 64.6, 7.8, 4, 1.8] },
            { role: 'key', rect: [11.7, 57.1, 3.9, 7.8, 1.8] },
            { role: 'key', rect: [23, 57.1, 3.9, 7.8, 1.8] },
            { role: 'key', circle: [19.3, 61, 2.6] },
            { role: 'key', rect: [78.2, 52.8, 6.6, 14.4, 0.8] },
            { role: 'edge', line: [78.2, 56.4, 84.8, 56.4] },
            { role: 'edge', line: [78.2, 60, 84.8, 60] },
            { role: 'edge', line: [78.2, 63.6, 84.8, 63.6] },
        ],
        sticks: [{ x: 23.5, y: 27.6, r: 13.4 }, { x: 76.5, y: 27.6, r: 13.4 }],
        trims: [
            { name: 'T3', x: 41.6, y: 35.6, orient: 'v', len: 5.8 },
            { name: 'T2', x: 58.4, y: 35.6, orient: 'v', len: 5.8 },
            { name: 'T4', x: 22.5, y: 46.7, orient: 'h', len: 5.6 },
            { name: 'T1', x: 77.5, y: 46.7, orient: 'h', len: 5.6 },
        ],
    },
    top: {
        depth: 32,
        behind: [
            { role: 'part', rect: [35, 26, 30, 9.6, 1.6] },
        ],
        body: 'M0.4,-5 V10 Q1,26.6 11,30.6 Q14.6,32 19,32 Q22.8,31.8 23.2,28.6 H76.8 Q77.2,31.8 81,32 Q85.4,32 89,30.6 Q99,26.6 99.6,10 V-5 Z',
        details: [
            { role: 'edge', d: 'M2,7 H31 Q33.6,7 34,5 L35.2,-0.4', mirror: true },
            { role: 'edge', d: 'M34,5 V13.4 H50', mirror: true },
            { role: 'part', circle: [39.4, 9, 1.7] },
            { role: 'part', rect: [58.2, 8.2, 4.8, 1.8, 0.9] },
            { role: 'part', rect: [44.8, 7.6, 10.4, 12, 1.2] },
            { role: 'part', d: 'M23,17.4 Q23,16.2 24.4,16.2 H75.6 Q77,16.2 77,17.4 V20 L75,21.6 Q50,23.4 25,21.6 L23,20 Z' },
        ],
    },
    controls: {
        SA: { face: 'front', x: 5.1, y: 10.4, basis: 'photo' },
        SB: { face: 'front', x: 17.8, y: 7, basis: 'photo' },
        SE: { face: 'top', x: 8.6, y: 14.6, basis: 'photo' },
        SC: { face: 'front', x: 82.2, y: 7, basis: 'photo' },
        SD: { face: 'front', x: 94.9, y: 10.4, basis: 'photo' },
        SF: { face: 'top', x: 91.4, y: 14.6, basis: 'photo' },
        P1: { label: 'S1', face: 'front', x: 33.5, y: 7.1, r: 3, basis: 'photo' },
        P2: { label: 'S2', face: 'front', x: 66.5, y: 7.1, r: 3, basis: 'photo' },
        P3: {
            label: '6POS', face: 'front', side: 'left', basis: 'photo',
            points: [[36.7, 44.4], [42, 44.4], [47.3, 44.4], [52.7, 44.4], [58, 44.4], [63.3, 44.4]],
        },
    },
};
