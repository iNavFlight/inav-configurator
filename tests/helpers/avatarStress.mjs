/**
 * Made-up drawing for the fullest row of the dropdown (Jumper T22: 12 switches, 6 function buttons,
 * 2 knobs, 4 sliders), with the switches closer together than their symbols are wide, sliders on the
 * rear and on the side, a turned trim and a thumb wheel. Not the real radio: a test of the layout.
 */
export const STRESS_ID = 't22';

export const stressDrawing = () => ({
    source: 'Made up for the layout test, no real transmitter, nothing read from a photo or manual.',
    front: {
        height: 92,
        behind: [{ role: 'part', rect: [48, -20, 4, 21, 1] }],
        body: 'M14,0 H86 Q100,0 100,14 V78 Q100,92 86,92 H14 Q0,92 0,78 V14 Q0,0 14,0 Z',
        details: [
            { role: 'screen', rect: [30, 58, 40, 24, 1] },
            { role: 'key', rect: [12, 60, 8, 4, 1], rot: 20, mirror: true },
        ],
        sticks: [{ x: 23, y: 36, r: 13 }, { x: 77, y: 36, r: 13 }],
        trims: [
            { name: 'T3', x: 40, y: 36, orient: 'v', len: 7, rot: 15 },
            { name: 'T2', x: 60, y: 36, orient: 'v', len: 7, rot: -15 },
            { name: 'T4', x: 23, y: 53, orient: 'h', len: 7 },
            { name: 'T1', x: 77, y: 53, orient: 'h', len: 7 },
        ],
    },
    top: { depth: 34, behind: [], body: 'M1,-4 V26 Q1,34 10,34 H90 Q99,34 99,26 V-4 Z', details: [] },
    controls: {
        SA: { face: 'front', x: 9, y: 13, basis: 'photo' },
        SC: { face: 'front', x: 16, y: 10, basis: 'photo' },
        SK: { face: 'front', x: 23, y: 9, basis: 'photo' },
        SB: { face: 'front', x: 91, y: 13, basis: 'photo' },
        SD: { face: 'front', x: 84, y: 10, basis: 'photo' },
        SL: { face: 'front', x: 77, y: 9, basis: 'photo' },
        SE: { face: 'top', x: 8, y: 8, form: 'button', basis: 'photo' },
        SG: { face: 'top', x: 15, y: 10, basis: 'photo' },
        SI: { face: 'top', x: 10, y: 34, on: 'rear', basis: 'photo' },
        SF: { face: 'top', x: 92, y: 8, form: 'button', basis: 'photo' },
        SH: { face: 'top', x: 85, y: 10, basis: 'photo' },
        SJ: { face: 'top', x: 90, y: 34, on: 'rear', basis: 'photo' },
        SW1: { face: 'front', x: 36, y: 52, basis: 'photo' },
        SW2: { face: 'front', x: 41, y: 52, basis: 'photo' },
        SW3: { face: 'front', x: 46, y: 52, basis: 'photo' },
        SW4: { face: 'front', x: 54, y: 52, basis: 'photo' },
        SW5: { face: 'front', x: 59, y: 52, basis: 'photo' },
        SW6: { face: 'front', x: 64, y: 52, basis: 'photo' },
        P1: { label: 'S1', face: 'front', x: 42, y: 12, r: 3, basis: 'photo' },
        P2: { label: 'S2', face: 'front', x: 58, y: 12, r: 3, basis: 'photo' },
        SL1: { label: 'S3', face: 'top', x: 24, y: 24, form: 'wheel', size: [3, 8], rot: 20, basis: 'photo' },
        SL2: { label: 'S4', face: 'top', x: 76, y: 24, form: 'wheel', size: [3, 8], rot: -20, basis: 'photo' },
        SL3: { label: 'LS', face: 'front', x: 0, y: 30, on: 'side', orient: 'v', len: 9, basis: 'photo' },
        SL4: { label: 'RS', face: 'front', x: 100, y: 30, on: 'side', orient: 'v', len: 9, basis: 'photo' },
    },
});
