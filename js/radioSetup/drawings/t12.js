'use strict';

// Jumper T12. Format: index.js.
export default {
    front: {
        height: 105.4,
        behind: [
            { role: 'part', rect: [47.6, -25, 4.8, 27, 1.6] },
            { role: 'part', d: 'M20.6,9 V-8 Q20.6,-10.6 23.2,-10.6 H76.8 Q79.4,-10.6 79.4,-8 V9 H77.2 V-7.2 Q77.2,-8.4 76,-8.4 H24 Q22.8,-8.4 22.8,-7.2 V9 Z' },
            { role: 'part', d: 'M14.4,10.4 L11.2,-0.8 L14,-1.6 L18,9.6 Z', mirror: true },
        ],
        body: 'M44,0 L36,1 Q27,3 22,5.4 L10.4,10.6 L8.6,13.4 Q3,15.8 1.2,21 Q0.2,28 0,47 L0.2,70 Q1,82 3.6,88 Q6.8,94.4 13.4,98.4 L15.6,105.4 H84.4 L86.6,98.4 Q93.2,94.4 96.4,88 Q99,82 99.8,70 L100,47 Q99.8,28 98.8,21 Q97,15.8 91.4,13.4 L89.6,10.6 L78,5.4 Q73,3 64,1 L56,0 Z',
        details: [
            { role: 'grip', d: 'M23.6,4.8 Q24.6,9 21.6,11.4 Q18.4,13.6 13.6,13.8 L8.6,13.4 L10.4,10.6 Z', mirror: true },
            { role: 'edge', d: 'M3.4,53 Q16,55.6 20.4,63 Q23.4,70 24,84 Q24.4,92 27,96.2', mirror: true },
            { role: 'edge', line: [14.6, 101.2, 85.4, 101.2] },
            { role: 'edge', line: [42, 20.6, 45, 20.6], mirror: true },
            { role: 'edge', line: [42.6, 23.4, 45.6, 23.4], mirror: true },
            { role: 'edge', line: [48.5, 20.6, 51.5, 20.6] },
            { role: 'edge', line: [48.5, 23.4, 51.5, 23.4] },
            { role: 'panel', rect: [42.4, 28.4, 15.2, 13.6, 0.8] },
            { role: 'key', d: 'M44.8,34.4 H55.2 L54.2,39 H45.8 Z' },
            { role: 'key', circle: [50, 58.3, 3] },
            { role: 'key', rect: [49.16, 56.44, 1.68, 3.72, 0.84] },
            { role: 'panel', d: 'M31.6,70.2 Q29.4,70.2 29.2,72.4 L28.6,93.4 Q28.6,96.4 31.4,96.4 H68.6 Q71.4,96.4 71.4,93.4 L70.8,72.4 Q70.6,70.2 68.4,70.2 Z' },
            { role: 'screen', rect: [35.2, 75.4, 29.6, 14.2, 0.4] },
            { role: 'key', d: 'M11.8,72.2 L20.1,74.7 L21,78 L12.7,75.3 Z' },
            { role: 'key', d: 'M12.9,78.4 L21.1,82.5 L22,87.2 L13.9,83.4 Z' },
            { role: 'key', d: 'M81.1,70.6 L90.9,68.4 L90.4,72.2 L80.4,74.9 Z' },
            { role: 'key', d: 'M79.2,76.2 L82.6,75.5 L83.1,81.6 L78.4,82.1 Z' },
            { role: 'key', d: 'M87.4,74.9 L91.2,74 L90.4,80.8 L87.1,81.4 Z' },
            { role: 'key', d: 'M79,83.7 L89.4,81.9 L88.9,85.2 L78.6,88.1 Z' },
        ],
        sticks: [{ x: 23.8, y: 40.9, r: 13 }, { x: 76.2, y: 40.9, r: 13 }],
        trims: [
            { x: 42, y: 58.3, orient: 'v', len: 6 },
            { x: 58, y: 58.3, orient: 'v', len: 6 },
            { x: 29.6, y: 63.6, orient: 'h', len: 6 },
            { x: 70.4, y: 63.6, orient: 'h', len: 6 },
        ],
    },
    top: {
        depth: 33,
        behind: [],
        body: 'M50,0 L36,0 L14,-3 L1,-6 L1,14 Q1.4,27 14,30.4 L30,33 H70 L86,30.4 Q98.6,27 99,14 L99,-6 L86,-3 L64,0 L50,0 Z',
        details: [
            { role: 'grip', d: 'M1.1,-3 Q12,-3.4 20,-1.4 Q23.6,2 22.6,12 Q20.8,24.6 12.4,29.8 Q2,26 1.1,14 Z', mirror: true },
            { role: 'panel', rect: [36, 20, 28, 8, 3] },
            { role: 'part', circle: [50, 24, 2.4] },
            { role: 'part', circle: [33, 13, 1.5] },
            { role: 'panel', rect: [67.6, 11.8, 5, 2.4, 0.4] },
        ],
    },
    controls: {
        SA: { face: 'front', x: 14, y: 20.6 },
        SB: { face: 'front', x: 25.2, y: 16.7 },
        SG: { face: 'top', x: 12.5, y: 16.5 },
        SC: { face: 'front', x: 74.8, y: 16.7 },
        SD: { face: 'front', x: 86, y: 20.6 },
        SH: { face: 'top', x: 87.5, y: 16.5 },
        P1: { label: 'AUX4', face: 'front', x: 0.4, y: 25.4, on: 'side', form: 'wheel', size: [2.4, 8], verified: false },
        P2: { label: 'AUX5', face: 'front', x: 99.6, y: 25.4, on: 'side', form: 'wheel', size: [2.4, 8], verified: false },
    },
};
