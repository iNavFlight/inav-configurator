'use strict';

// FrSky Tandem XE/XE RS/XE RS HD. Format: index.js.
export default {
    source: 'Front read by eye from the maker\'s straight product photo of the XE (frsky-rc.com); the radio prints numbers at the switches (1 = SA, 2 = SB, 4 = SD, 5 = SE, 8 = SH, 9 = SI, 11 = SK, 12 = SL after the XE and XE RS manuals), L1, L2 and the trims as printed, T5 and T6 on the XE RS. No switch, knob or slider sits on the upper edge, so there is only the front view. Assumed: the order of the four knobs (P1 to P4), of the two side levers (SL3, SL4) and of SW1 to SW6, their Ethos names are not documented, and that the XE-S has the same case. Width measured over the hand rests.',
    front: {
        height: 60.5,
        behind: [
            // carrying bar on two posts, fold-out stand
            { role: 'part', rect: [30.2, -8.4, 3.8, 10, 0.4], mirror: true },
            { role: 'part', rect: [18, -12.5, 64, 5.1, 2.5] },
            { role: 'part', d: 'M20.4,59 L14.6,61.2 L8,64.4 H7 V68 H10 V65.8 L15.6,63 L20.6,61.4 Z', mirror: true },
        ],
        body: 'M18,0 H82 Q86.6,0.4 86.8,5 L86.2,14 L86,21.6 H93.2 Q98.8,30 99.8,46 V51.4 L97,55.9 H86.8 V56.6 Q86.4,60.5 81.6,60.5 H18.4 Q13.6,60.5 13.2,56.6 V55.9 H3 L0.2,51.4 V46 Q1.2,30 6.8,21.6 H14 L13.8,14 L13.2,5 Q13.4,0.4 18,0 Z',
        details: [
            // seam to the hand rests, face plates
            { role: 'edge', d: 'M14,21.6 L14.4,55.9', mirror: true },
            { role: 'edge', d: 'M15.8,14.8 V56.2 Q15.8,58.2 17.8,58.2 H50 M15.8,14.8 H50', mirror: true },
            { role: 'edge', d: 'M30.4,14.8 V17.8 M30.4,35.6 V58.2', mirror: true },
            // switch fields with the blanks, small display
            { role: 'panel', rect: [21, 2.7, 18.8, 10.9, 0.5], mirror: true },
            { role: 'edge', circle: [36.1, 5.4, 1.5], mirror: true },
            { role: 'edge', circle: [36.1, 11.1, 1.5], mirror: true },
            { role: 'panel', rect: [39.8, 0.5, 20.4, 13.1, 0.5] },
            { role: 'screen', rect: [42.9, 2, 14.2, 11, 0.3] },
            { role: 'key', rect: [48.1, 22.7, 3.8, 7.8, 0.6] },
            { role: 'panel', rect: [33.9, 35.4, 32.2, 21.9, 0.8] },
            { role: 'screen', rect: [36.5, 38.3, 27, 16.1, 0.4] },
            { role: 'edge', circle: [23.5, 48, 4.7], mirror: true },
            { role: 'key', circle: [23.5, 48, 3.6], mirror: true },
            { role: 'key', circle: [23.5, 48, 1.8], mirror: true },
            { role: 'edge', line: [20.9, 56.5, 26.1, 56.5], mirror: true },
        ],
        sticks: [{ x: 29.1, y: 26.7, r: 8.8 }, { x: 70.9, y: 26.7, r: 8.8 }],
        trims: [
            { name: 'T5', x: 19.2, y: 17.1, orient: 'v', len: 3 },
            { name: 'T6', x: 80.8, y: 17.1, orient: 'v', len: 3 },
            { name: 'T3', x: 40, y: 26.7, orient: 'v', len: 3.2 },
            { name: 'T2', x: 60, y: 26.7, orient: 'v', len: 3.2 },
            { name: 'T4', x: 28.4, y: 37.7, orient: 'h', len: 3 },
            { name: 'T1', x: 71.6, y: 37.7, orient: 'h', len: 3 },
        ],
    },
    top: null,
    controls: {
        SA: { face: 'front', x: 24.5, y: 5.3, sym: [16, -5.4], basis: 'photo' },
        SB: { face: 'front', x: 30.3, y: 5.3, sym: [34.8, -18.6], basis: 'photo' },
        SD: { face: 'front', x: 24.5, y: 11.2, sym: [27.6, -8.6], basis: 'photo' },
        SE: { face: 'front', x: 30.3, y: 11.2, sym: [44.8, -19.4], basis: 'photo' },
        SH: { face: 'front', x: 69.7, y: 5.3, sym: [65.2, -18.6], basis: 'photo' },
        SI: { face: 'front', x: 75.5, y: 5.3, sym: [84, -5.4], basis: 'photo' },
        SK: { face: 'front', x: 69.7, y: 11.2, sym: [55.2, -19.4], basis: 'photo' },
        SL: { face: 'front', x: 75.5, y: 11.2, sym: [72.4, -8.6], basis: 'photo' },
        SW1: { face: 'front', x: 30.4, y: 43.3, verified: false, basis: 'photo' },
        SW2: { face: 'front', x: 30.4, y: 48, basis: 'photo' },
        SW3: { face: 'front', x: 30.4, y: 52.6, basis: 'photo' },
        SW4: { face: 'front', x: 69.6, y: 43.3, verified: false, basis: 'photo' },
        SW5: { face: 'front', x: 69.6, y: 48, basis: 'photo' },
        SW6: { face: 'front', x: 69.6, y: 52.6, basis: 'photo' },
        P1: { face: 'front', x: 17.8, y: 5.6, r: 2.1, verified: false, basis: 'photo' },
        P2: { face: 'front', x: 17.8, y: 11.4, r: 2.1, verified: false, basis: 'photo' },
        P3: { face: 'front', x: 82.2, y: 5.6, r: 2.1, verified: false, basis: 'photo' },
        P4: { face: 'front', x: 82.2, y: 11.4, r: 2.1, verified: false, basis: 'photo' },
        SL1: { label: 'L1', face: 'front', x: 45.6, y: 26, orient: 'v', len: 10.6, basis: 'photo' },
        SL2: { label: 'L2', face: 'front', x: 54.4, y: 26, orient: 'v', len: 10.6, basis: 'photo' },
        SL3: { face: 'front', x: 12.6, y: 16.4, on: 'side', orient: 'v', len: 4.6, verified: false, basis: 'photo' },
        SL4: { face: 'front', x: 87.4, y: 16.4, on: 'side', orient: 'v', len: 4.6, verified: false, basis: 'photo' },
    },
};
