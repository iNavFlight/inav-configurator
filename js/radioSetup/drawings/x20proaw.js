'use strict';

// FrSky Tandem X20 Pro AW. Format: index.js.
export default {
    source: 'The drawing of the X20 Pro (x20pro.js): the Pro AW has the same places with other caps and side sliders. SG is a latching 2-position switch, as the Ethos 26.2.1 simulator of the X20PROAW target configures it. Front read by eye from the maker\'s straight product photo of the X20 Pro (frsky-rc.com); names as printed on the radio and in the labelled figures of the X20 Pro manual, SI, SJ, SK and SL from its back figure (SWI, SWJ, SK, SL), mirrored to the pilot\'s view. Shoulder from the perspective figure of the manual and the X20 of the same case family, depth of SE to SH about a tenth uncertain. Assumed: the numbering of SW1 to SW6. Screen tower shortened by half a unit, shoulder depth enlarged for the symbols.',
    front: {
        height: 72.8,
        behind: [
            // levers of the shoulder switches, feet
            { role: 'part', d: 'M14,2.4 L10.4,-5.2 L13.2,-6.4 L15.7,1.4 Z', mirror: true },
            { role: 'part', d: 'M7.2,5.6 L4.7,0.4 L7.6,-1 L8.8,5 Z', mirror: true },
            { role: 'part', rect: [24.8, 71.4, 5.6, 2.6, 0.4], mirror: true },
        ],
        body: 'M20.2,0 H79.8 L84,1.8 L90,5 L96.4,7.2 Q98.2,8 98.8,10 L100,14.6 V66.4 Q100,72.8 93.6,72.8 H6.4 Q0,72.8 0,66.4 V14.6 L1.2,10 Q1.8,8 3.6,7.2 L10,5 L16,1.8 Z',
        details: [
            // raised corner with the front levers
            { role: 'edge', d: 'M1.2,10.4 L3,14.2 Q4,15.8 6.2,15.2 L17.4,11.6 Q19.4,10.8 19.4,8.6 V4.4 Q19.4,1.8 16.4,1.8', mirror: true },
            // face plate and centre panel
            { role: 'edge', d: 'M2,16.4 V66 Q2,70.4 6.4,70.4 H22.4', mirror: true },
            { role: 'edge', d: 'M20.8,15.2 V17 M22.4,45.6 V68.6 Q22.4,69.8 23.6,69.8 H50', mirror: true },
            // screen tower
            { role: 'part', d: 'M22,-25.9 H78 Q79.8,-25.9 79.8,-24.1 L78.8,15.2 H21.2 L20.2,-24.1 Q20.2,-25.9 22,-25.9 Z' },
            { role: 'screen', rect: [26.3, -20.6, 47.4, 28.4, 0.5] },
            { role: 'panel', d: 'M50,25.8 Q54.9,25.8 54.9,30.6 L53.4,38.4 Q52.8,42.4 50,42.4 Q47.2,42.4 46.6,38.4 L45.1,30.6 Q45.1,25.8 50,25.8 Z' },
            { role: 'key', circle: [50, 30.6, 3.8] },
            { role: 'key', circle: [50, 38.7, 2.7] },
            { role: 'edge', line: [50, 36, 50, 41.4] },
            { role: 'edge', d: 'M45.2,46.8 H54.8 M45.2,48.2 H54.8 M45.2,49.6 H54.8' },
            // frames of the long trims
            { role: 'panel', rect: [36.4, 26.6, 5, 15.2, 0.6], mirror: true },
            { role: 'panel', circle: [24.1, 59.9, 8], mirror: true },
            { role: 'key', circle: [24.1, 59.9, 6.6], mirror: true },
            { role: 'key', circle: [24.1, 59.9, 3.3], mirror: true },
        ],
        sticks: [{ x: 18.2, y: 31.3, r: 14.6 }, { x: 81.8, y: 31.3, r: 14.6 }],
        trims: [
            { name: 'T3', x: 38.9, y: 34.2, orient: 'v', len: 13.4 },
            { name: 'T2', x: 61.1, y: 34.2, orient: 'v', len: 13.4 },
            { name: 'T4', x: 33.2, y: 48.1, orient: 'h', len: 12 },
            { name: 'T1', x: 66.8, y: 48.1, orient: 'h', len: 12 },
            { name: 'T5', x: 14.4, y: 50, orient: 'v', len: 5.6 },
            { name: 'T6', x: 85.6, y: 50, orient: 'v', len: 5.6 },
        ],
    },
    top: {
        depth: 34,
        behind: [
            // carrying bar
            { role: 'part', d: 'M25,33 L16.4,40 Q16,40.4 16,41.4 V44 Q16,45.6 17.6,45.6 H82.4 Q84,45.6 84,44 V41.4 Q84,40.4 83.6,40 L75,33 H69 L74.6,38 V41.4 H25.4 V38 L31,33 Z' },
        ],
        body: 'M0.4,-4 V25 Q0.6,30 4,32.6 Q6,34 9.4,34 H90.6 Q94,34 96,32.6 Q99.4,30 99.6,25 V-4 Z',
        details: [
            { role: 'edge', d: 'M0.6,8.6 L6,10 L20.2,5.4', mirror: true },
            { role: 'edge', line: [21, 18, 21, 34], mirror: true },
            // top of the screen tower
            { role: 'part', d: 'M20.2,0 H79.8 V17 Q79.8,18.6 78.2,18.6 H21.8 Q20.2,18.6 20.2,17 Z' },
            { role: 'panel', rect: [31.6, 21.8, 36.8, 8.6, 0.8] },
            { role: 'part', circle: [26, 26, 3.2], mirror: true },
        ],
    },
    controls: {
        SA: { face: 'front', x: 5.5, y: 10.1, basis: 'photo' },
        SB: { face: 'front', x: 14.6, y: 6.8, basis: 'photo' },
        SC: { face: 'front', x: 85.4, y: 6.8, basis: 'photo' },
        SD: { face: 'front', x: 94.5, y: 10.1, basis: 'photo' },
        SE: { face: 'top', x: 8.2, y: 13.6, basis: 'manual' },
        SF: { face: 'top', x: 15, y: 27, basis: 'manual' },
        SG: { face: 'top', x: 91.8, y: 13.6, basis: 'manual' },
        SH: { face: 'top', x: 85, y: 27, basis: 'manual' },
        SI: { face: 'top', x: 32.5, y: 34, on: 'rear', basis: 'manual' },
        SJ: { face: 'top', x: 67.5, y: 34, on: 'rear', basis: 'manual' },
        SK: { face: 'top', x: 5.9, y: 34, on: 'rear', form: 'button', basis: 'manual' },
        SL: { face: 'top', x: 94.1, y: 34, on: 'rear', form: 'button', basis: 'manual' },
        SW1: { face: 'front', x: 36.9, y: 55.2, verified: false, basis: 'photo' },
        SW2: { face: 'front', x: 39.3, y: 59.8, basis: 'photo' },
        SW3: { face: 'front', x: 36.9, y: 64.3, basis: 'photo' },
        SW4: { face: 'front', x: 63.1, y: 55.2, verified: false, basis: 'photo' },
        SW5: { face: 'front', x: 60.7, y: 59.8, basis: 'photo' },
        SW6: { face: 'front', x: 63.1, y: 64.3, basis: 'photo' },
        P1: { label: 'S1', face: 'front', x: 39.4, y: 19.6, r: 2.8, basis: 'photo' },
        P2: { label: 'S2', face: 'front', x: 60.6, y: 19.6, r: 2.8, basis: 'photo' },
        SL1: { face: 'front', x: -0.8, y: 17.7, on: 'side', orient: 'v', len: 8, basis: 'photo' },
        SL2: { face: 'front', x: 100.8, y: 17.7, on: 'side', orient: 'v', len: 8, basis: 'photo' },
        SL3: { label: 'S3', face: 'front', x: 50, y: 60.9, orient: 'v', len: 14.8, basis: 'photo' },
    },
};
