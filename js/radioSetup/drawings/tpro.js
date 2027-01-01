'use strict';

// Jumper T-Pro. Format: index.js.
export default {
    front: {
        height: 71.7,
        behind: [
            { role: 'part', d: 'M50,-25 Q30,-25 16,-23.2 Q13.6,-22.8 12,-20.8 L9.4,-17.2 L10.4,-16.2 L38.6,-15.6 Q42.2,-15.4 42.4,-12 L42.4,4 H57.6 L57.6,-12 Q57.8,-15.4 61.4,-15.6 L89.6,-16.2 L90.6,-17.2 L88,-20.8 Q86.4,-22.8 84,-23.2 Q70,-25 50,-25 Z' },
            { role: 'part', rect: [38, -1.6, 24, 6.4, 1.2] },
            { role: 'part', rect: [24.4, -1.9, 4.4, 5, 1.2], mirror: true },
        ],
        body: 'M36,3.4 L31,1.4 Q25.4,-0.2 18.4,0.8 Q11,2.2 7,8 Q4.8,11.6 4.2,18 L1.4,44 L0.1,59 Q-0.2,69.6 7,71.4 Q13.4,72.4 18.4,67.8 Q21.4,64.6 22.8,60 L27.4,50.8 Q30.4,44.9 35.6,44.9 H64.4 Q69.6,44.9 72.6,50.8 L77.2,60 Q78.6,64.6 81.6,67.8 Q86.6,72.4 93,71.4 Q100.2,69.6 99.9,59 L98.6,44 L95.8,18 Q95.2,11.6 93,8 Q89,2.2 81.6,0.8 Q74.6,-0.2 69,1.4 L64,3.4 Z',
        details: [
            { role: 'panel', rect: [39.8, 9.5, 20.4, 12.8, 1] },
            { role: 'screen', rect: [41.1, 10.7, 17.8, 10.4, 0.4] },
            { role: 'key', circle: [50, 28, 3.2] },
            { role: 'key', rect: [49.1, 26.02, 1.79, 3.97, 0.9] },
            { role: 'key', circle: [50, 34.8, 2.2] },
            { role: 'edge', line: [10.8, 36, 14.4, 37.2] },
            { role: 'edge', line: [15.6, 36.2, 18.2, 37.1] },
            { role: 'edge', line: [10.2, 38.6, 13.2, 39.6] },
            { role: 'edge', line: [14.4, 38.6, 18, 39.8] },
            { role: 'key', circle: [23.4, 45, 2.9] },
            { role: 'key', circle: [20.8, 51.8, 2.9] },
            { role: 'key', circle: [18.2, 58.6, 2.9] },
            { role: 'key', d: 'M72.2,46.4 L81.8,42.6 L85.5,56.6 L79,59.2 Z' },
            { role: 'edge', line: [74.6, 45.4, 80.6, 58.6] },
            { role: 'edge', line: [77, 44.5, 82.2, 57.9] },
            { role: 'edge', line: [79.4, 43.6, 83.8, 57.3] },
        ],
        sticks: [{ x: 21.6, y: 21.2, r: 12.8 }, { x: 78.4, y: 21.2, r: 12.8 }],
        trims: [
            { x: 41.1, y: 34.8, orient: 'pad' },
            { x: 58.9, y: 34.8, orient: 'pad' },
        ],
    },
    top: {
        depth: 35,
        behind: [],
        body: 'M50,-1.2 L37,-1.2 L31,-2 L12,-2 L5.6,-4.4 L5.6,2 Q0.8,8 0.8,17 Q1.6,33.2 14.6,35 Q24.6,35.4 29,29.6 Q31.8,27 35.6,27 H64.4 Q68.2,27 71,29.6 Q75.4,35.4 85.4,35 Q98.4,33.2 99.2,17 Q99.2,8 94.4,2 L94.4,-4.4 L88,-2 L69,-2 L63,-1.2 L50,-1.2 Z',
        details: [
            { role: 'edge', d: 'M1.4,19.6 Q12,18.2 28,19.2 L31,27.6', mirror: true },
            { role: 'part', rect: [36, 9.6, 28, 10, 1.2] },
            { role: 'part', rect: [42.6, -1, 14.8, 19.6, 1] },
            { role: 'panel', rect: [40.4, 23.3, 5.8, 2.4, 1.2] },
            { role: 'panel', rect: [49, 23.6, 2, 1.8, 0.4] },
            { role: 'part', circle: [57, 24.6, 1.4] },
        ],
    },
    controls: {
        SA: { face: 'top', x: 23.9, y: 13.3, verified: false },
        SC: { face: 'top', x: 11, y: 13.8, verified: false },
        SB: { face: 'top', x: 76.1, y: 13.3, verified: false },
        SD: { face: 'top', x: 89, y: 13.8, verified: false },
        SW1: { face: 'front', x: 34.6, y: 6.2, verified: false },
        SW2: { face: 'front', x: 40.8, y: 6.2 },
        SW3: { face: 'front', x: 46.9, y: 6.2 },
        SW4: { face: 'front', x: 53.1, y: 6.2 },
        SW5: { face: 'front', x: 59.2, y: 6.2 },
        SW6: { face: 'front', x: 65.4, y: 6.2 },
        P1: { label: 'S1', face: 'top', x: 15.5, y: 27.4, form: 'wheel', size: [11.5, 4] },
        P2: { label: 'S2', face: 'top', x: 84.5, y: 27.4, form: 'wheel', size: [11.5, 4] },
    },
};
