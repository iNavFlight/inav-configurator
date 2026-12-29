'use strict';

// KAVAN V20/V20 Pro. Format: index.js.
export default {
    source: 'Front read by eye from a straight product photo of the V20 Pro (aerobertics.be); the V20 has the same layout in the figures of the KAVAN quick start guides. Shoulder from a photo of the V20 Pro from above and behind, the two buttons on the back from the back figure, both mirrored to the pilot\'s view. KAVAN numbers the switches 1 to 8 and the front buttons 9 to 14; that 1 to 8 are SA to SH, the rear buttons SI and SJ and 9 to 14 SW1 to SW6 is assumed from place and type on the FrSky X20, which runs the same system. Screen tower shortened by 2.4 units, shoulder depth enlarged for the symbols.',
    front: {
        height: 80,
        behind: [
            // carrying bar, levers of the shoulder switches
            { role: 'part', d: 'M11,-7.4 H89 L90.8,-6.6 V-1.6 L86,5 H14 L9.2,-1.6 V-6.6 Z' },
            { role: 'part', d: 'M14.4,2 L11,-7.9 L13,-8.6 L16.8,1.2 Z', mirror: true },
            { role: 'part', d: 'M8.8,4 L6.7,-2 L8.8,-2.8 L10.2,3.2 Z', mirror: true },
        ],
        body: 'M20.5,0 H79.5 L90.4,3.6 L96.8,5.8 Q100,7.2 100,10.8 V73 Q99.8,76.4 97,77.6 Q95.4,78.6 93,79 L82,80 H18 L7,79 Q4.6,78.6 3,77.6 Q0.2,76.4 0,73 V10.8 Q0,7.2 3.2,5.8 L9.6,3.6 Z',
        details: [
            // rubber grips
            { role: 'grip', d: 'M0.2,40.1 Q5.6,50.6 18.6,50.6 H20.6 L13.2,69.4 L17.6,80 L7,79 Q4.6,78.6 3,77.6 Q0.2,76.4 0.2,73 Z', mirror: true },
            // screen tower
            { role: 'part', d: 'M22.8,-25.8 H77.2 Q79.4,-25.8 79.4,-23.4 L79,14.4 H21 L20.6,-23.4 Q20.6,-25.8 22.8,-25.8 Z' },
            { role: 'panel', d: 'M23,-23.4 H77 Q78.7,-23.4 78.7,-21.6 L78.3,13.8 H21.7 L21.3,-21.6 Q21.3,-23.4 23,-23.4 Z' },
            { role: 'screen', rect: [26.2, -19, 47.6, 25.3, 0.5] },
            // centre strip
            { role: 'panel', rect: [44.5, 15, 11, 46.8, 0.2] },
            { role: 'key', circle: [50, 29.1, 3.9] },
            { role: 'key', circle: [50, 36.9, 2.7] },
            { role: 'edge', line: [50, 34.2, 50, 39.6] },
            // menu cross and rotary knob
            { role: 'key', d: 'M22.6,62.8 H26.6 V65.6 L24.6,67.4 L22.6,65.6 Z' },
            { role: 'key', d: 'M22.6,76 H26.6 V73.2 L24.6,71.4 L22.6,73.2 Z' },
            { role: 'key', d: 'M18,67.4 V71.4 H20.8 L22.6,69.4 L20.8,67.4 Z' },
            { role: 'key', d: 'M31.2,67.4 V71.4 H28.4 L26.6,69.4 L28.4,67.4 Z' },
            { role: 'key', circle: [24.6, 69.4, 1.4] },
            { role: 'key', circle: [75.4, 69.4, 6.7] },
            { role: 'key', circle: [75.4, 69.4, 4] },
        ],
        sticks: [{ x: 18.4, y: 30.5, r: 14.5 }, { x: 81.6, y: 30.5, r: 14.5 }],
        trims: [
            { name: 'T3', x: 39.1, y: 33.3, orient: 'v', len: 13 },
            { name: 'T2', x: 60.9, y: 33.3, orient: 'v', len: 13 },
            { name: 'T4', x: 34.1, y: 47, orient: 'h', len: 13 },
            { name: 'T1', x: 65.9, y: 47, orient: 'h', len: 13 },
        ],
    },
    top: {
        depth: 34,
        behind: [
            // carrying bar and the grips below the case
            { role: 'part', d: 'M27,33 L10.2,39 Q9.4,39.4 9.4,40.4 V44 Q9.4,45.6 11,45.6 H89 Q90.6,45.6 90.6,44 V40.4 Q90.6,39.4 89.8,39 L73,33 H69 L74.4,38 V41 H25.6 V38 L31,33 Z' },
            { role: 'grip', d: 'M1,14 L2.6,25 Q3.4,28.4 6,30.4 L10.6,33.4 L22,33.6 V20 Z', mirror: true },
        ],
        body: 'M0.2,-4 V16.6 Q0.4,18.8 2.4,20.4 L20,33.2 Q21.2,34 23,34 H77 Q78.8,34 80,33.2 L97.6,20.4 Q99.6,18.8 99.8,16.6 V-4 Z',
        details: [
            { role: 'edge', line: [20.6, 4, 20.6, 33.4], mirror: true },
            // top of the screen tower, port strip with the antenna caps
            { role: 'part', d: 'M20.6,0 H79.4 V13 Q79.4,14.6 77.8,14.6 H22.2 Q20.6,14.6 20.6,13 Z' },
            { role: 'panel', rect: [32, 18.4, 36, 7, 0.6] },
            { role: 'part', circle: [26, 22, 3.4], mirror: true },
        ],
    },
    controls: {
        SA: { face: 'front', x: 6.7, y: 8.9, verified: false, basis: 'photo' },
        SB: { face: 'front', x: 15.1, y: 5.9, verified: false, basis: 'photo' },
        SC: { face: 'front', x: 84.9, y: 5.9, verified: false, basis: 'photo' },
        SD: { face: 'front', x: 93.3, y: 8.9, verified: false, basis: 'photo' },
        SE: { face: 'top', x: 9.5, y: 7.8, verified: false, basis: 'photo' },
        SF: { face: 'top', x: 14.7, y: 24.5, verified: false, basis: 'photo' },
        SG: { face: 'top', x: 90.5, y: 7.8, verified: false, basis: 'photo' },
        SH: { face: 'top', x: 85.3, y: 24.5, verified: false, basis: 'photo' },
        SI: { face: 'top', x: 32.4, y: 34, on: 'rear', verified: false, basis: 'manual' },
        SJ: { face: 'top', x: 67.6, y: 34, on: 'rear', verified: false, basis: 'manual' },
        SW1: { face: 'front', x: 24.6, y: 54.4, verified: false, basis: 'photo' },
        SW2: { face: 'front', x: 31.8, y: 57.1, basis: 'photo' },
        SW3: { face: 'front', x: 38.9, y: 59.9, basis: 'photo' },
        SW4: { face: 'front', x: 61.1, y: 59.9, verified: false, basis: 'photo' },
        SW5: { face: 'front', x: 68.2, y: 57.1, basis: 'photo' },
        SW6: { face: 'front', x: 75.4, y: 54.4, basis: 'photo' },
        P1: { label: 'S1', face: 'front', x: 39.1, y: 19.7, r: 2.8, basis: 'photo' },
        P2: { label: 'S2', face: 'front', x: 60.9, y: 19.7, r: 2.8, basis: 'photo' },
        SL1: { face: 'front', x: -0.8, y: 16.5, on: 'side', orient: 'v', len: 9, basis: 'photo' },
        SL2: { face: 'front', x: 100.8, y: 16.5, on: 'side', orient: 'v', len: 9, basis: 'photo' },
        SL3: { label: 'S3', face: 'front', x: 50, y: 51.2, orient: 'v', len: 16, basis: 'photo' },
    },
};
