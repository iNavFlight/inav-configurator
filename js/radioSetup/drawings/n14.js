'use strict';

// BETAFPV NexRadio 14. Format: index.js.
export default {
    source: 'Front and shoulder measured from the labelled figures "Functional Overview" of the maker\'s user manual (support.betafpv.com), checked against the maker\'s product photos (betafpv.com); names from the same figures. SE (2-position) and SF (momentary) are levers on the shoulder corners, S2 (left) and S1 (right) thumb wheels behind them; P1 and P2 the knobs between the gimbals. Two 4-way trim pads below the knobs.',
    front: {
        height: 76.1,
        behind: [
            // levers of SE and SF on the shoulder corners, module rail on the top edge
            { role: 'part', d: 'M8.6,3.8 L4.4,-1.6 Q4,-2.4 4.8,-2.8 L6.2,-3.6 Q7,-4 7.4,-3.2 L11,2.4 Z', mirror: true },
            { role: 'part', rect: [28, -2.2, 6, 3.2, 0.6] },
            { role: 'part', rect: [35.8, -2, 36, 2.8, 0.6] },
        ],
        body: 'M12,0 H88 Q98.4,0.6 99.6,12 L100,40 V62 Q100,76.1 86,76.1 H14 Q0,76.1 0,62 V40 L0.4,12 Q1.6,0.6 12,0 Z',
        details: [
            { role: 'edge', d: 'M0.1,43.9 Q0.6,51.7 10,51.7 H50', mirror: true },
            { role: 'panel', d: 'M38.8,1.4 H61.2 L56.6,13 H43.4 Z' },
            { role: 'screen', rect: [43, 3.4, 14.3, 8.1, 0.8] },
            { role: 'key', rect: [46.4, 28.5, 7.4, 6.8, 1.4] },
            { role: 'key', rect: [48.6, 36.3, 3.2, 0.9, 0.45] },
            { role: 'part', rect: [46.4, 39, 7.4, 6.6, 1.4] },
            { role: 'panel', rect: [16.9, 54.4, 10, 15.6, 1] },
            { role: 'key', rect: [19.7, 55.4, 6.1, 3.6, 0.8] },
            { role: 'key', rect: [19.7, 60.6, 6.1, 3.6, 0.8] },
            { role: 'key', rect: [19.7, 65.5, 6.1, 3.6, 0.8] },
            { role: 'key', rect: [30.5, 57.4, 6.1, 9.6, 1.5], mirror: true },
            { role: 'panel', rect: [39.8, 56.2, 20.5, 12, 1] },
            { role: 'screen', rect: [41, 57.5, 18, 9.6, 0.6] },
            { role: 'panel', rect: [73.2, 54.6, 9.9, 15.4, 1] },
            { role: 'key', rect: [74.3, 56.3, 5.8, 12.4, 1] },
        ],
        sticks: [{ x: 22.2, y: 30.4, r: 15 }, { x: 77.8, y: 30.4, r: 15 }],
        trims: [{ x: 41.2, y: 44.2, orient: 'pad' }, { x: 59, y: 44.2, orient: 'pad' }],
    },
    top: {
        depth: 31.2,
        behind: [],
        body: 'M0.6,-4 L0,10 Q0,26 8,30 Q12,31.2 16,31.2 Q22,31.2 28,26 L32,24.6 H68 L72,26 Q78,31.2 84,31.2 Q88,31.2 92,30 Q100,26 100,10 L99.4,-4 Z',
        details: [
            { role: 'panel', d: 'M3,4.6 Q3,3.4 4.4,3.3 L20,3.2 Q22.2,3.2 22.2,5.4 V22 Q22.2,28.4 15,28.6 Q8,28.6 5,24 Q3,20 3,12 Z', mirror: true },
            { role: 'part', circle: [43.4, 4.6, 1.4] },
            { role: 'part', rect: [54, 3.6, 5.2, 1.8, 0.9] },
            { role: 'part', rect: [26.8, 11.7, 48.3, 13.2, 3] },
            { role: 'edge', line: [29, 15.4, 64.4, 15.4] },
        ],
    },
    controls: {
        SA: { face: 'front', x: 19.3, y: 7, basis: 'manual' },
        SB: { face: 'front', x: 28.8, y: 7, basis: 'manual' },
        SC: { face: 'front', x: 71.4, y: 7, basis: 'manual' },
        SD: { face: 'front', x: 80.9, y: 7, basis: 'manual' },
        SE: { face: 'top', x: 8.3, y: 9.3, basis: 'manual' },
        SF: { face: 'top', x: 91.7, y: 9.3, basis: 'manual' },
        P1: { face: 'front', x: 43.7, y: 20, r: 3.6, basis: 'manual' },
        P2: { face: 'front', x: 56.4, y: 20, r: 3.6, basis: 'manual' },
        SL1: { label: 'S1', face: 'top', x: 88.4, y: 20, form: 'wheel', size: [9.1, 2.4], basis: 'manual' },
        SL2: { label: 'S2', face: 'top', x: 11.6, y: 20, form: 'wheel', size: [9.1, 2.4], basis: 'manual' },
    },
};
