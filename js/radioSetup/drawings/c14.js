'use strict';

// iFlight Commando 14. Format: index.js.
export default {
    source: 'Front read by eye from the labelled figure of the maker\'s manual, checked against the maker\'s photos (shop.iflight.com); names from the same figure. Shoulder from the figures of the manual seen from behind, mirrored to the pilot\'s view: SE and SF are large latching push buttons, LS and RS thumb wheels at the rear. Antennas shortened, shoulder depth slightly enlarged.',
    front: {
        height: 86.5,
        behind: [
            // two folding antennas in V, caps of SE and SF, feet
            { role: 'part', d: 'M25,4 L9.8,-19.6 Q9.2,-20.8 10.2,-21.6 L14,-24 Q15.2,-24.6 16,-23.4 L30.6,0.6 Z', mirror: true },
            { role: 'edge', line: [19.4, -7.4, 25.4, -11.2], mirror: true },
            { role: 'part', d: 'M5.8,8.4 V4.6 Q5.8,3.2 7.2,2.6 L16.4,-1 Q18.2,-1.4 18.4,0.4 V4 Z', mirror: true },
            { role: 'part', rect: [19.6, 84.6, 7, 2.9, 0.8], mirror: true },
        ],
        body: 'M20.3,0 H79.7 Q81.6,0.2 83,1.2 L94.4,6.6 Q96.6,8 97,11.3 L98.6,19.5 L99.4,30.2 L100,42.2 Q100,49 99.7,55.2 Q99,62 94.9,73.5 Q92,80 85.6,85 Q83.4,86.5 80.8,86.5 H19.2 Q16.6,86.5 14.4,85 Q8,80 5.1,73.5 Q1,62 0.3,55.2 Q0,49 0,42.2 L0.6,30.2 L1.4,19.5 L3,11.3 Q3.4,8 5.6,6.6 L17,1.2 Q18.4,0.2 20.3,0 Z',
        details: [
            { role: 'edge', d: 'M1.5,20.4 L18.6,12.8 Q21.8,11.4 25.4,11.4 H50', mirror: true },
            { role: 'grip', d: 'M0.1,50 H4.2 Q5.6,62 10.4,71.4 Q13.6,77.6 18.8,84.4 L17,86 Q8.6,81.4 5.2,73.5 Q1,62 0.3,55.2 Z', mirror: true },
            { role: 'edge', d: 'M44.8,1.4 H55.2' },
            { role: 'panel', d: 'M15,17.1 H29.4 L36.9,24.6 V39 L29.4,46.5 H15 L7.5,39 V24.6 Z', mirror: true },
            { role: 'key', rect: [47.1, 13.4, 5.8, 5.6, 1.2] },
            { role: 'screen', rect: [43.2, 21.9, 13.6, 7.1, 1] },
            { role: 'key', circle: [50, 34.9, 2.7] },
            { role: 'key', circle: [50, 43.4, 2.4] },
            { role: 'screen', rect: [23.2, 47.8, 53.6, 30.6, 0.8] },
            { role: 'key', d: 'M13.2,52.2 L20,51 V55.9 H13.2 Z', mirror: true },
            { role: 'key', rect: [13.2, 57.6, 6.8, 4.7, 0.5], mirror: true },
            { role: 'key', rect: [13.2, 64, 6.8, 4.7, 0.5], mirror: true },
            { role: 'key', d: 'M13.2,70.4 H20 V75.4 L13.2,74 Z', mirror: true },
        ],
        sticks: [{ x: 22.2, y: 31.8, r: 12 }, { x: 77.8, y: 31.8, r: 12 }],
        trims: [{ x: 40.6, y: 34.9, orient: 'pad' }, { x: 59.4, y: 34.9, orient: 'pad' }],
    },
    top: {
        depth: 33,
        behind: [
            { role: 'part', d: 'M26,20 H74 L72,31 Q71.6,32.6 70,32.6 H30 Q28.4,32.6 28,31 Z' },
        ],
        body: 'M1.4,-4 L0.4,8 Q0,20 5,27 Q9.6,33 15.4,33 Q21,33 24.6,28 L28,24 H72 L75.4,28 Q79,33 84.6,33 Q90.4,33 95,27 Q100,20 99.6,8 L98.6,-4 Z',
        details: [
            { role: 'panel', rect: [5.6, 6.6, 11.6, 11.6, 1.6], mirror: true },
            { role: 'edge', d: 'M0.6,19.6 Q10,21 24,19.6 L28,24', mirror: true },
            { role: 'part', rect: [23.6, 9, 52.8, 8.8, 1.8] },
            { role: 'edge', line: [32, 9, 32, 17.8], mirror: true },
            { role: 'panel', rect: [38, 18.8, 24, 3.4, 0.4] },
        ],
    },
    controls: {
        SA: { face: 'front', x: 16.4, y: 8.5, basis: 'manual' },
        SB: { face: 'front', x: 25.9, y: 5.9, basis: 'manual' },
        SC: { face: 'front', x: 74.1, y: 5.9, basis: 'manual' },
        SD: { face: 'front', x: 83.6, y: 8.5, basis: 'manual' },
        SE: { face: 'top', x: 11.4, y: 12.4, form: 'button', basis: 'manual' },
        SF: { face: 'top', x: 88.6, y: 12.4, form: 'button', basis: 'manual' },
        P1: { label: 'S1', face: 'front', x: 36.1, y: 6, r: 3.1, basis: 'manual' },
        P2: { label: 'S2', face: 'front', x: 63.9, y: 6, r: 3.1, basis: 'manual' },
        SL1: { label: 'LS', face: 'top', x: 15.2, y: 24.1, form: 'wheel', size: [11.6, 3.6], basis: 'manual' },
        SL2: { label: 'RS', face: 'top', x: 84.8, y: 24.1, form: 'wheel', size: [11.6, 3.6], basis: 'manual' },
    },
};
