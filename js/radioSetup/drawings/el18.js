'use strict';

// FlySky EL18. Format: index.js.
export default {
    source: 'Front and the four rear levers from the labelled front and back figures of the EL18 manual, checked against the maker\'s photos (flysky-cn.com). SE to SH sit under the two rear blocks and point towards the grips; shape of the shoulder and their depth from photos of the NV14, which has the same housing. The two trims are mini joysticks. VRA = P1 and VRB = P2 after EdgeTX targets/pl18/hal.h.',
    front: {
        height: 89.5,
        behind: [],
        body: 'M22,0.3 H34.4 L34.7,3.8 H65.3 L65.6,0.3 H78 Q79.2,0.4 80,1.4 L83.4,5.4 Q88.6,14 91,21 Q95.4,38 97,52 L98.8,73 L99.6,82 Q100.4,88 94.2,89.5 Q90.2,89.5 88.8,85.6 L87.4,81.6 Q83,72 79.4,60 Q76.6,52.2 69,51.9 H67 Q65.4,52.2 65.2,54 V64 Q65,68.6 60.4,68.8 H39.6 Q35,68.6 34.8,64 V54 Q34.6,52.2 33,51.9 H31 Q23.4,52.2 20.6,60 Q17,72 12.6,81.6 L11.2,85.6 Q9.8,89.5 5.8,89.5 Q-0.4,88 0.4,82 L1.2,73 L3,52 Q4.6,38 9,21 Q11.4,14 16.6,5.4 L20,1.4 Q20.8,0.4 22,0.3 Z',
        details: [
            { role: 'edge', d: 'M34.7,3.8 L34.2,20 L34.7,53', mirror: true },
            { role: 'edge', d: 'M21.8,0.4 L18.6,5.6 H34.5', mirror: true },
            { role: 'edge', d: 'M34.5,8.4 H65.5 M47.5,3.8 L47.8,6.7 H52.2 L52.5,3.8' },
            { role: 'panel', rect: [38.7, 5.3, 6, 1.7, 0.4] },
            { role: 'panel', rect: [56.3, 5.5, 3.6, 1.5, 0.7] },
            { role: 'panel', d: 'M39.4,16.6 H60.6 Q63.4,16.8 63.7,19.4 Q65,37 63.5,54.2 Q63.1,56.9 60.6,57 H39.4 Q36.9,56.9 36.5,54.2 Q35,37 36.3,19.4 Q36.6,16.8 39.4,16.6 Z' },
            { role: 'screen', rect: [37.8, 18.7, 24.4, 36.1, 0.6] },
            { role: 'key', d: 'M35,63 H41.4 Q43.4,63 43.4,65 V68.6 H39.6 Q35.4,68.4 35,64.4 Z', mirror: true },
            { role: 'part', rect: [47, 60.2, 6, 10.4, 0.6] },
            { role: 'part', rect: [48.5, 65, 3, 8.2, 0.4] },
            { role: 'edge', d: 'M8.2,24.4 Q11.8,24.4 11.4,28.2 M15.4,49.4 Q17.6,50.6 17.5,53 Q17,56.4 14.6,56.6 H10.4 Q7,56.8 5.6,59.4 L2,66.4', mirror: true },
            { role: 'edge', rect: [3.8, 68, 3.3, 9.8, 1.6], rot: 13, mirror: true },
            { role: 'edge', rect: [9.6, 69.4, 3.3, 9.8, 1.6], rot: 13, mirror: true },
            { role: 'edge', d: 'M0.9,79 Q5.6,84.8 12.8,81.6 M0.4,82.8 Q4.8,88.2 11.4,85.4', mirror: true },
        ],
        sticks: [{ x: 21.3, y: 37.6, r: 12.9 }, { x: 78.7, y: 37.6, r: 12.9 }],
        trims: [{ x: 28.8, y: 21.1, orient: 'pad' }, { x: 71.2, y: 21.1, orient: 'pad' }],
    },
    top: {
        depth: 33,
        behind: [],
        body: 'M9,-5.8 V5 Q9.8,11.4 15,13 L19.4,14 L20.4,31 Q20.6,33 22.6,33 H32.6 Q34.6,33 34.6,31 V20 H65.4 V31 Q65.4,33 67.4,33 H77.4 Q79.4,33 79.6,31 L80.6,14 L85,13 Q90.2,11.4 91,5 V-5.8 Z',
        details: [
            { role: 'edge', d: 'M34.6,20 V-0.8', mirror: true },
            { role: 'edge', d: 'M19.4,14 V5.4 Q19.4,3.4 21.4,3.4 H34.6', mirror: true },
            { role: 'panel', rect: [47.6, 8, 4.8, 12, 0.4] },
            { role: 'part', rect: [38.8, 9.6, 6, 2.4, 0.4] },
            { role: 'part', circle: [58.1, 10.8, 1.8] },
        ],
    },
    controls: {
        SA: { face: 'front', x: 19.2, y: 18.7, basis: 'manual' },
        SB: { face: 'front', x: 21.9, y: 10.7, basis: 'manual' },
        SC: { face: 'front', x: 78.1, y: 10.7, basis: 'manual' },
        SD: { face: 'front', x: 80.8, y: 18.7, basis: 'manual' },
        SE: { face: 'top', x: 22.2, y: 29.4, on: 'rear', basis: 'manual' },
        SF: { face: 'top', x: 22.2, y: 33, on: 'rear', basis: 'manual' },
        SG: { face: 'top', x: 77.8, y: 33, on: 'rear', basis: 'manual' },
        SH: { face: 'top', x: 77.8, y: 29.4, on: 'rear', basis: 'manual' },
        P1: { label: 'VRA', face: 'front', x: 29.6, y: 12.1, r: 3.1, basis: 'manual' },
        P2: { label: 'VRB', face: 'front', x: 70.4, y: 12.1, r: 3.1, basis: 'manual' },
    },
};
