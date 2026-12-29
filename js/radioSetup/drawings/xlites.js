'use strict';

// FrSky Taranis X-Lite S/PRO. Format: index.js.
export default {
    source: 'Front and shoulder read by eye from the labelled front and top figures of the maker\'s X-Lite S/Pro manual, checked against the maker\'s front photos of the S and the Pro and the photo of the Pro from above (frsky-rc.com); names from the same figures. One cross-shaped pad trims both sticks. Shoulder depth enlarged for the symbols.',
    front: {
        height: 71.5,
        behind: [
            // levers of the shoulder switches
            { role: 'part', d: 'M25.4,6.6 L23.2,1.2 L25.6,0.2 L28.2,5.4 Z', mirror: true },
            { role: 'part', d: 'M18.2,10 L16.6,6.6 L18.6,5.6 L20.6,9 Z', mirror: true },
        ],
        body: 'M34.6,0 H65.4 L70.9,2.8 L90,13.4 Q91,14 91.5,16.5 L96.1,38 L99.3,54.3 Q100,58 100,61 Q99.6,67.4 95.6,70 Q91,72.8 87.6,69.6 L82.1,63.9 L68.6,46.4 Q67.4,44.9 65.4,44.9 H34.6 Q32.6,44.9 31.4,46.4 L17.9,63.9 L12.4,69.6 Q9,72.8 4.4,70 Q0.4,67.4 0,61 Q0,58 0.7,54.3 L3.9,38 L8.5,16.5 Q9,14 10,13.4 L29.1,2.8 Z',
        details: [
            { role: 'edge', d: 'M29.1,2.8 L35.6,7.4 H50', mirror: true },
            { role: 'edge', d: 'M0.2,59 L17.8,64', mirror: true },
            { role: 'panel', d: 'M24,12.4 L33.8,18 V29.4 L24,35 L14.2,29.4 V18 Z', mirror: true },
            { role: 'key', rect: [44.2, 9, 11.6, 3.6, 1.8] },
            { role: 'panel', rect: [37, 16.2, 26, 15.1, 0.8] },
            { role: 'screen', rect: [39, 18.1, 22, 11.4, 0.4] },
            { role: 'key', d: 'M36.2,33.8 H39.8 V37.2 H43.2 V40.8 H39.8 V44.2 H36.2 V40.8 H32.8 V37.2 H36.2 Z' },
            { role: 'edge', d: 'M47.2,37.2 H52.8 M47.2,39 H52.8' },
            { role: 'key', circle: [61, 36.3, 2.4] },
            { role: 'key', circle: [66.6, 37.7, 1.8] },
            { role: 'key', circle: [61.6, 42, 1.9] },
        ],
        sticks: [{ x: 24, y: 23.7, r: 8 }, { x: 76, y: 23.7, r: 8 }],
        trims: [{ x: 38, y: 39, orient: 'pad' }],
    },
    top: {
        depth: 35,
        behind: [],
        body: 'M10,-3.6 Q0.2,6 0.2,17.6 Q1,27 5.4,31.6 Q9,35 14,35 Q18.4,34.6 21.4,31.4 Q24.6,32 28,29.6 L32,26.8 H68 L72,29.6 Q75.4,32 78.6,31.4 Q81.6,34.6 86,35 Q91,35 94.6,31.6 Q99,27 99.8,17.6 Q99.8,6 90,-3.6 Z',
        details: [
            { role: 'panel', d: 'M32,24.6 L28.6,27 Q24.4,30 20.4,27.4 Q14.4,21 12,13 Q11.4,6.4 16,3.4 Q19,1.6 26,1.6 H74 Q81,1.6 84,3.4 Q88.6,6.4 88,13 Q85.6,21 79.6,27.4 Q75.6,30 71.4,27 L68,24.6 Z' },
            { role: 'edge', d: 'M34.8,2 L33.6,24.6', mirror: true },
            { role: 'part', rect: [41.6, 26.4, 16.8, 2.8, 0.6] },
            { role: 'part', circle: [50, 18.4, 3.5] },
        ],
    },
    controls: {
        SA: { face: 'top', x: 25.9, y: 8.3, basis: 'manual' },
        SB: { face: 'top', x: 74.1, y: 8.3, basis: 'manual' },
        SC: { face: 'top', x: 19.5, y: 22.7, basis: 'manual' },
        SD: { face: 'top', x: 80.5, y: 22.7, basis: 'manual' },
        SE: { face: 'top', x: 27.9, y: 15.7, basis: 'manual' },
        SF: { face: 'top', x: 72.1, y: 15.7, basis: 'manual' },
        P1: { label: 'S1', face: 'top', x: 33.8, y: 22.1, form: 'wheel', size: [9.4, 4.2], basis: 'manual' },
        P2: { label: 'S2', face: 'top', x: 66.2, y: 22.1, form: 'wheel', size: [9.4, 4.2], basis: 'manual' },
    },
};
