'use strict';

// Jumper T-Pro S. Format: index.js.
export default {
    source: 'Front read by eye from the maker\'s front photo (jumper-rc.com), shoulder from dealer photos (rotorama.com). The antenna covers the wheels and part of the latching bars: their depth is estimated after the T-Pro. Which EdgeTX letter belongs to the left and which to the right is assumed (nothing printed on the radio, no letters in the manual). The six button places of the T-Pro are closed here.',
    front: {
        height: 69.4,
        behind: [
            { role: 'part', d: 'M50,-18.4 Q30.5,-18.4 20.5,-17.4 Q17.5,-17 15.9,-15.6 L10.5,-12 L10.5,-10.6 H89.5 L89.5,-12 L84.1,-15.6 Q82.5,-17 79.5,-17.4 Q69.5,-18.4 50,-18.4 Z' },
            { role: 'part', rect: [43.6, -10.6, 12.8, 9, 1] },
            { role: 'part', d: 'M50,-17.6 Q45.2,-17.6 45.2,-13.4 L45.2,-9.6 Q45.2,-7 50,-7 Q54.8,-7 54.8,-9.6 L54.8,-13.4 Q54.8,-17.6 50,-17.6 Z' },
            { role: 'part', rect: [38, -4.6, 5.6, 8.5, 0.8], mirror: true },
            { role: 'part', rect: [25, -1.9, 4.4, 5, 1.2], mirror: true },
        ],
        body: 'M38,3.6 L33,1 Q29.6,-0.1 25,0 L17.4,0.8 L11,3.5 Q9.2,4.4 8.2,6.2 Q5.8,9.8 5.2,13.4 L3.2,28 L0.2,56 Q-0.4,66 5.4,68.4 Q12,71 17.6,66.8 Q20.4,64.2 22,60.2 L27.6,49 Q30,44.1 35.4,44.1 H64.6 Q70,44.1 72.4,49 L78,60.2 Q79.6,64.2 82.4,66.8 Q88,71 94.6,68.4 Q100.4,66 99.8,56 L96.8,28 L94.8,13.4 Q94.2,9.8 91.8,6.2 Q90.8,4.4 89,3.5 L82.6,0.8 L75,0 Q70.4,-0.1 67,1 L62,3.6 Z',
        details: [
            { role: 'edge', rect: [32.2, 6, 4.6, 1.7, 0.8], mirror: true },
            { role: 'edge', rect: [38.4, 6, 4.6, 1.7, 0.8], mirror: true },
            { role: 'edge', rect: [44.6, 6, 4.6, 1.7, 0.8], mirror: true },
            { role: 'panel', rect: [39.6, 11, 20.8, 11.4, 1] },
            { role: 'screen', rect: [40.8, 12.1, 18.4, 9.2, 0.4] },
            { role: 'key', circle: [50, 29.1, 3] },
            { role: 'key', rect: [49.16, 27.24, 1.68, 3.72, 0.84] },
            { role: 'key', circle: [50, 35.9, 2.2] },
            { role: 'edge', line: [11.2, 36.4, 14.8, 37.6] },
            { role: 'edge', line: [16, 36.6, 18.6, 37.5] },
            { role: 'edge', line: [10.6, 39, 13.6, 40] },
            { role: 'edge', line: [14.8, 39, 18.4, 40.2] },
            { role: 'key', circle: [23.4, 45.6, 2.9] },
            { role: 'key', circle: [20.8, 52.4, 2.9] },
            { role: 'key', circle: [18.2, 59.2, 2.9] },
            { role: 'key', d: 'M72.5,46.4 L81.8,43.6 L85.3,56.4 L79,58.6 Z' },
            { role: 'edge', line: [74.8, 45.7, 80.6, 58] },
            { role: 'edge', line: [77.2, 45, 82.2, 57.5] },
            { role: 'edge', line: [79.5, 44.3, 83.8, 56.9] },
        ],
        sticks: [{ x: 21.8, y: 22.7, r: 12.4 }, { x: 78.2, y: 22.7, r: 12.4 }],
        trims: [
            { x: 41.2, y: 35.9, orient: 'pad' },
            { x: 58.8, y: 35.9, orient: 'pad' },
        ],
    },
    top: {
        depth: 35,
        behind: [],
        body: 'M50,-1.2 L37,-1.2 L31,-2 L12,-2 L5.6,-4.4 L5.6,2 Q0.8,8 0.8,17 Q1.6,33.2 14.6,35 Q24.6,35.4 29,29.6 Q31.8,27 35.6,27 H64.4 Q68.2,27 71,29.6 Q75.4,35.4 85.4,35 Q98.4,33.2 99.2,17 Q99.2,8 94.4,2 L94.4,-4.4 L88,-2 L69,-2 L63,-1.2 L50,-1.2 Z',
        details: [
            { role: 'edge', d: 'M1,17.6 L6,15.8 H26 Q28.6,16 29.4,18.6 L32,27.4', mirror: true },
            { role: 'part', rect: [37, 5.4, 26, 6.8, 1] },
            { role: 'part', rect: [43, 4.6, 14, 14, 3] },
        ],
    },
    controls: {
        SA: { face: 'top', x: 26.1, y: 10.2, verified: false, basis: 'photo' },
        SC: { face: 'top', x: 14, y: 10.7, verified: false, basis: 'photo' },
        SE: { face: 'top', x: 17.4, y: 20.6, form: 'button', verified: false, basis: 'photo' },
        SB: { face: 'top', x: 73.9, y: 10.2, verified: false, basis: 'photo' },
        SD: { face: 'top', x: 86, y: 10.7, verified: false, basis: 'photo' },
        SF: { face: 'top', x: 82.6, y: 20.6, form: 'button', verified: false, basis: 'photo' },
        P1: { label: 'S1', face: 'top', x: 17, y: 27.8, form: 'wheel', size: [11.5, 3.8], verified: false, basis: 'photo' },
        P2: { label: 'S2', face: 'top', x: 83, y: 27.8, form: 'wheel', size: [11.5, 3.8], verified: false, basis: 'photo' },
    },
};
