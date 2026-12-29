'use strict';

// FrSky Twin X Lite/X Lite S/XLite RII. Format: index.js.
export default {
    source: 'Front read by eye from the maker\'s straight product photo of the XLite RII with the screen closed (frsky-rc.com), X Lite and X Lite S compared with it; T5 and T6 as printed. Shoulder from a straight photo of the X Lite S with all names printed (buddyrc.com), mirrored to the pilot\'s view, checked against the RII manual. The power button and the trims T1 to T4 lie under the sliding screen and are not drawn. Assumed: the numbering of SW1 to SW4 and that the XLite P has the same case. Shoulder depth enlarged for the symbols.',
    front: {
        height: 64.5,
        behind: [
            // levers of the shoulder switches
            { role: 'part', d: 'M15.4,3 L14.5,-1 Q14.8,-1.9 16,-1.8 L17.4,2.4 Z', mirror: true },
        ],
        body: 'M25,0 H75 L83.8,2.1 L93.6,5.5 Q95.2,6.2 95.6,8 L96.5,10.4 L98.5,26.1 L99.8,44.1 L100,54 Q99.8,57.6 95.7,60.8 Q90.6,63.8 85.4,64.5 Q81.4,64.6 79.8,61.2 L76.9,52.2 L72,39.4 Q71.2,37.2 69.8,37.3 Q68.8,37.4 68.6,38.6 L68.2,41.2 Q67.6,43.2 65.6,43.2 H34.4 Q32.4,43.2 31.8,41.2 L31.4,38.6 Q31.2,37.4 30.2,37.3 Q28.8,37.2 28,39.4 L23.1,52.2 L20.2,61.2 Q18.6,64.6 14.6,64.5 Q9.4,63.8 4.3,60.8 Q0.2,57.6 0,54 L0.2,44.1 L1.5,26.1 L3.5,10.4 L4.4,8 Q4.8,6.2 6.4,5.5 L16.2,2.1 Z',
        details: [
            { role: 'panel', circle: [15.5, 20.2, 9.9], mirror: true },
            // display unit, closed
            { role: 'part', rect: [25.4, -4.3, 49.2, 34.5, 2.6] },
            { role: 'edge', d: 'M25.6,27.4 Q26,28.6 28,28.6 H50', mirror: true },
            { role: 'screen', rect: [30, 0, 40, 24.3, 0.5] },
            { role: 'edge', d: 'M47,31.8 H53 M46.4,33.2 H53.6 M47,34.6 H53' },
            { role: 'key', circle: [18.9, 38.1, 6.3], mirror: true },
            { role: 'key', circle: [18.9, 38.1, 2.6], mirror: true },
            { role: 'edge', d: 'M14.5,33.6 L17.1,36.2 M23.3,33.6 L20.7,36.2 M14.5,42.6 L17.1,40 M23.3,42.6 L20.7,40' },
        ],
        sticks: [{ x: 15.5, y: 20.2, r: 7.7 }, { x: 84.5, y: 20.2, r: 7.7 }],
        trims: [
            { name: 'T5', x: 38, y: 33.7, orient: 'h', len: 5.6 },
            { name: 'T6', x: 62, y: 33.7, orient: 'h', len: 5.6 },
        ],
    },
    top: {
        depth: 34,
        behind: [
            // battery cover
            { role: 'part', rect: [35.6, 20, 28.8, 8.6, 1] },
        ],
        body: 'M3.4,-3 L2.6,11.6 Q3,20 6.8,25.6 Q10.4,31.6 15.6,33.6 Q19,34.8 21.4,31.8 L24.4,26.8 Q26,24 29,24 H71 Q74,24 75.6,26.8 L78.6,31.8 Q81,34.8 84.4,33.6 Q89.6,31.6 93.2,25.6 Q97,20 97.4,11.6 L96.6,-3 Z',
        details: [
            // inset plate with the levers, port strip in the middle
            { role: 'edge', d: 'M25.4,2.4 H6 Q4.2,2.4 4.2,5 L4.4,12 Q5,19.4 8.4,24.6 Q11.6,29.8 16.2,31.4 Q18.6,32.2 20.2,30 L23.2,25 Q24.8,22.4 28,22.4', mirror: true },
            { role: 'panel', d: 'M30.2,12.4 H69.8 L71.4,21.4 H28.6 Z' },
            { role: 'edge', circle: [38.4, 17.2, 1.6] },
            { role: 'edge', rect: [43, 16, 5.2, 2.4, 0.3] },
            { role: 'edge', rect: [51.8, 16.2, 6.6, 1.8, 0.3] },
            { role: 'edge', circle: [63.4, 17.2, 1.6] },
            { role: 'panel', d: 'M25.4,0 H74.6 V9 L72.8,10.6 H27.2 L25.4,9 Z' },
        ],
    },
    controls: {
        SA: { face: 'top', x: 16.2, y: 6.6, basis: 'photo' },
        SB: { face: 'top', x: 83.8, y: 6.6, basis: 'photo' },
        SC: { face: 'top', x: 12.6, y: 25.8, basis: 'photo' },
        SD: { face: 'top', x: 87.4, y: 25.8, basis: 'photo' },
        SE: { face: 'top', x: 15, y: 19.4, basis: 'photo' },
        SF: { face: 'top', x: 85, y: 19.4, basis: 'photo' },
        SW1: { face: 'front', x: 41.4, y: 38.1, verified: false, basis: 'photo' },
        SW2: { face: 'front', x: 47.1, y: 38.1, basis: 'photo' },
        SW3: { face: 'front', x: 52.9, y: 38.1, basis: 'photo' },
        SW4: { face: 'front', x: 58.6, y: 38.1, basis: 'photo' },
        SL1: { label: 'L1', face: 'top', x: 23.6, y: 18.7, form: 'wheel', size: [7.6, 3.2], basis: 'photo' },
        SL2: { label: 'L2', face: 'top', x: 76.4, y: 18.7, form: 'wheel', size: [7.6, 3.2], basis: 'photo' },
    },
};
