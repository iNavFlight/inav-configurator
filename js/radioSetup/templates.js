'use strict';

import { edgetxFunctionGroupValues, edgetxMultiposValues } from './ranges.js';
import { deepFreeze } from './util.js';

// The transmitters' hardware; the modes proposed for them are in profiles.js.
//
// inventory: switch types '2pos', '3pos', 'momentary', '6pos'; others 'pot', 'slider', 'trim'.
//   edgetxSource  name of the mix source where it is not the element's own name
//   holds         keeps its position although it is no 2- or 3-position switch
//   verified: false  existence or behaviour not confirmed, using it gives a finding
// layout: face 'front' or 'top' (shoulder), x / y 0..1 on that face as the pilot sees it; estimated places

const POS_2 = Object.freeze(['Up', 'Down']);
export const POS_3 = Object.freeze(['Up', 'Mid', 'Down']);
const POS_BTN = Object.freeze(['Released', 'Pressed']);
const POS_6 = Object.freeze(['1', '2', '3', '4', '5', '6']);
export const SIX_EDGES = Object.freeze([900, 1100, 1325, 1500, 1675, 1900, 2100]);

// EdgeTX util/hw_defs/switch_config.py:708-719, pot_config.py:196-202, targets/horus/hal.h:433-455. Places estimated from a photo.
const horus = {
    id: 'horus',
    name: 'Horus-Style (X10S / TX16S)',
    edgetxBoard: 'x10',
    inventory: [
        { name: 'SA', type: '3pos', positions: POS_3 },
        { name: 'SB', type: '3pos', positions: POS_3 },
        { name: 'SC', type: '3pos', positions: POS_3 },
        { name: 'SD', type: '3pos', positions: POS_3 },
        { name: 'SE', type: '3pos', positions: POS_3 },
        { name: 'SF', type: '2pos', positions: POS_2 },
        { name: 'SG', type: '3pos', positions: POS_3 },
        { name: 'SH', type: 'momentary', positions: POS_BTN },
        { name: 'S1', type: 'pot' },
        // Edges in the middle between what ExpressLRS Hybrid, Wide and Full Res make of two neighbours: Hybrid sends steps
        // 2 and 5 as 1275 and 1725 us, the others as 1193 and 1808 us
        { name: '6POS', type: '6pos', positions: POS_6, edgetxSource: 'P2', holds: true,
            edgetxValues: edgetxMultiposValues(6), edges: SIX_EDGES },
        { name: 'S2', type: 'pot' },
        { name: 'LS', type: 'slider' },
        { name: 'RS', type: 'slider' },
        { name: 'T1', type: 'trim' }, { name: 'T2', type: 'trim' }, { name: 'T3', type: 'trim' },
        { name: 'T4', type: 'trim' }, { name: 'T5', type: 'trim' }, { name: 'T6', type: 'trim' },
    ],
    layout: {
        aspect: 0.67,
        elements: {
            // Order checked on a real X10S, depth estimated
            SE: { face: 'top', side: 'left', x: 0.12, y: 0.15 },
            SF: { face: 'top', side: 'left', x: 0.22, y: 0.80 },
            SG: { face: 'top', side: 'right', x: 0.88, y: 0.15 },
            SH: { face: 'top', side: 'right', x: 0.78, y: 0.80 },
            SA: { face: 'front', side: 'left', x: 0.08, y: 0.20 },
            SB: { face: 'front', side: 'left', x: 0.18, y: 0.20 },
            SC: { face: 'front', side: 'right', x: 0.82, y: 0.20 },
            SD: { face: 'front', side: 'right', x: 0.92, y: 0.20 },
            S1: { face: 'front', side: 'left', x: 0.36, y: 0.09 },
            '6POS': { face: 'front', side: 'right', x: 0.50, y: 0.09 },
            S2: { face: 'front', side: 'right', x: 0.64, y: 0.09 },
            LS: { face: 'front', side: 'left', x: 0.02, y: 0.55, orient: 'v', len: 0.28 },
            RS: { face: 'front', side: 'right', x: 0.98, y: 0.55, orient: 'v', len: 0.28 },
            T1: { face: 'front', side: 'left', x: 0.24, y: 0.86, orient: 'h' },
            T2: { face: 'front', side: 'left', x: 0.08, y: 0.62, orient: 'v' },
            T3: { face: 'front', side: 'right', x: 0.92, y: 0.62, orient: 'v' },
            T4: { face: 'front', side: 'right', x: 0.76, y: 0.86, orient: 'h' },
            T5: { position: null },
            T6: { position: null },
        },
    },
};

// GX12 manual A1.8 page 1, EdgeTX targets/taranis/hal.h:1735-1750, 1305-1340, defaults model_init.cpp:105-131. Places read from the maker's photos.
const gx12 = {
    id: 'gx12',
    name: 'RadioMaster GX12',
    edgetxBoard: 'gx12',
    inventory: [
        { name: 'SA', type: 'momentary', positions: POS_BTN },
        { name: 'SB', type: '3pos', positions: POS_3 },
        { name: 'SC', type: '3pos', positions: POS_3 },
        { name: 'SD', type: 'momentary', positions: POS_BTN },
        { name: 'SE', type: '3pos', positions: POS_3 },
        { name: 'SF', type: '3pos', positions: POS_3 },
        { name: 'SG', type: 'momentary', positions: POS_BTN },
        { name: 'SH', type: 'momentary', positions: POS_BTN },
        { name: 'S1', type: 'slider' },
        { name: 'S2', type: 'slider' },
        { name: 'P1', type: 'pot' },
        { name: 'P2', type: 'pot' },
        // The function switches SW1..SW6, by default one group "always on" with the mix source GR1
        { name: 'GR1', type: '6pos', positions: POS_6, edgetxValues: edgetxFunctionGroupValues(6, true) },
        { name: 'T1', type: 'trim' }, { name: 'T2', type: 'trim' }, { name: 'T3', type: 'trim' }, { name: 'T4', type: 'trim' },
    ],
    layout: {
        aspect: 0.813,
        elements: {
            SB: { face: 'top', side: 'left', x: 0.205, y: 0.27 },
            SG: { face: 'top', side: 'left', x: 0.08, y: 0.31 },
            S1: { face: 'top', side: 'left', x: 0.19, y: 0.57, orient: 'h', len: 0.09 },
            SE: { face: 'top', side: 'left', x: 0.10, y: 0.72 },
            SC: { face: 'top', side: 'right', x: 0.795, y: 0.27 },
            SH: { face: 'top', side: 'right', x: 0.92, y: 0.31 },
            S2: { face: 'top', side: 'right', x: 0.81, y: 0.57, orient: 'h', len: 0.09 },
            SF: { face: 'top', side: 'right', x: 0.90, y: 0.72 },
            SA: { face: 'front', side: 'left', x: 0.122, y: 0.246 },
            SD: { face: 'front', side: 'right', x: 0.878, y: 0.246 },
            T3: { face: 'front', side: 'left', x: 0.40, y: 0.561, orient: 'v' },
            T2: { face: 'front', side: 'right', x: 0.60, y: 0.561, orient: 'v' },
            T4: { face: 'front', side: 'left', x: 0.266, y: 0.708, orient: 'h' },
            T1: { face: 'front', side: 'right', x: 0.734, y: 0.708, orient: 'h' },
            GR1: { face: 'front', side: 'left',
                points: [[0.354, 0.716], [0.399, 0.716], [0.444, 0.716], [0.556, 0.716], [0.601, 0.716], [0.646, 0.716]] },
            P1: { face: 'front', side: 'left', x: 0.398, y: 0.871 },
            P2: { face: 'front', side: 'right', x: 0.602, y: 0.871 },
        },
    },
};

// EdgeTX util/hw_defs/switch_config.py:754-762, targets/taranis/hal.h:1797-1810 (one pot), quick start guide page 3. Places estimated.
const pocket = {
    id: 'pocket',
    name: 'RadioMaster Pocket',
    edgetxBoard: 'pocket',
    inventory: [
        { name: 'SA', type: '2pos', positions: POS_2 },
        { name: 'SB', type: '3pos', positions: POS_3 },
        { name: 'SC', type: '3pos', positions: POS_3 },
        { name: 'SD', type: '2pos', positions: POS_2 },
        { name: 'SE', type: 'momentary', positions: POS_BTN },
        { name: 'S1', type: 'pot' },
        { name: 'T1', type: 'trim' }, { name: 'T2', type: 'trim' }, { name: 'T3', type: 'trim' }, { name: 'T4', type: 'trim' },
    ],
    layout: {
        aspect: 0.62,
        elements: {
            SA: { face: 'top', side: 'left', x: 0.10, y: 0.45 },
            SB: { face: 'top', side: 'left', x: 0.21, y: 0.45 },
            SE: { face: 'top', side: 'left', x: 0.32, y: 0.45 },
            SC: { face: 'top', side: 'right', x: 0.79, y: 0.45 },
            SD: { face: 'top', side: 'right', x: 0.90, y: 0.45 },
            T1: { face: 'front', side: 'left', x: 0.25, y: 0.86, orient: 'h' },
            T2: { face: 'front', side: 'left', x: 0.41, y: 0.55, orient: 'v' },
            T3: { face: 'front', side: 'right', x: 0.59, y: 0.55, orient: 'v' },
            T4: { face: 'front', side: 'right', x: 0.75, y: 0.86, orient: 'h' },
            S1: { face: 'top', side: 'right', x: 0.844, y: 0.742 },
        },
    },
};

// The transmitters below take their places from the drawings. Facts: EdgeTX v2.12.6.

// EdgeTX default of a new model: SW1..SW6 are group 1 "always on" (model_init.cpp:105-131, mixer.cpp:459-482)
const functionGroup = () => ({ name: 'GR1', type: '6pos', positions: POS_6, edgetxValues: edgetxFunctionGroupValues(6, true) });
const trims = (n) => Array.from({ length: n }, (_, i) => ({ name: `T${i + 1}`, type: 'trim' }));

// EdgeTX util/hw_defs/switch_config.py:562-581, pot_config.py:207-214. SH is a push button (quick start guide page 1). A swapped switch panel is caught by the card check (radioSd.js).
const tx16smk3 = {
    id: 'tx16smk3',
    name: 'RadioMaster TX16S Mark III',
    edgetxBoard: 'tx16smk3',
    inventory: [
        { name: 'SA', type: '3pos', positions: POS_3 },
        { name: 'SB', type: '3pos', positions: POS_3 },
        { name: 'SC', type: '3pos', positions: POS_3 },
        { name: 'SD', type: '3pos', positions: POS_3 },
        { name: 'SE', type: '3pos', positions: POS_3 },
        { name: 'SF', type: '2pos', positions: POS_2 },
        // Before SG and SH on purpose: channels go in inventory order, and ExpressLRS sends up to CH12 only
        functionGroup(),
        { name: 'SG', type: '3pos', positions: POS_3 },
        // A push button that EdgeTX sets up as 2POS; both types send the same values, so radio.yml may say either
        { name: 'SH', type: 'momentary', positions: POS_BTN, edgetxTypes: ['TOGGLE', '2POS'] },
        { name: 'S1', type: 'pot' },
        { name: 'S2', type: 'pot' },
        { name: 'LS', type: 'slider' },
        { name: 'RS', type: 'slider' },
        ...trims(6),
    ],
    layout: { aspect: 1.077, elements: {} },
};

// The TX15 and the Jumper T15 have the same EdgeTX controls with other names for the front switches: TX15 SA SB | SC SD,
// T15 SA SC | SD SB
// EdgeTX util/hw_defs/switch_config.py:518-532, pot_config.py:174-177, manual V1.5 page 1. The Max has the same board.
const tx15 = {
    id: 'tx15',
    name: 'RadioMaster TX15',
    edgetxBoard: 'tx15',
    inventory: [
        { name: 'SA', type: '3pos', positions: POS_3 },
        { name: 'SB', type: '3pos', positions: POS_3 },
        { name: 'SC', type: '3pos', positions: POS_3 },
        { name: 'SD', type: '3pos', positions: POS_3 },
        // A 3-position module can replace SE or SF; radio.yml then says 3POS and the SD card check stops the write
        { name: 'SE', type: '2pos', positions: POS_2 },
        { name: 'SF', type: 'momentary', positions: POS_BTN },
        { name: 'S1', type: 'pot' },
        { name: 'S2', type: 'pot' },
        functionGroup(),
        ...trims(4),
    ],
    layout: { aspect: 0.913, elements: {} },
};

// EdgeTX boards t15, t15pro and t15h7: util/hw_defs/switch_config.py:268-, 438-, 453-, pot_config.py:147-150, 178-185.
const t15 = {
    id: 't15',
    name: 'Jumper T15 / T15 Pro / T15-H7',
    // The Pro and the H7 have another schema, which the generator takes from the chosen row
    edgetxBoard: 't15',
    inventory: [
        // EdgeTX sets up SA-SD as 3POS (switch_config.py); which of them is physically a 2-position switch is not proven.
        // A 2-position switch in a 3-position slot only loses Mid.
        { name: 'SA', type: '3pos', positions: POS_3 },
        { name: 'SB', type: '3pos', positions: POS_3 },
        { name: 'SC', type: '3pos', positions: POS_3 },
        { name: 'SD', type: '3pos', positions: POS_3 },
        { name: 'SE', type: '2pos', positions: POS_2 },
        { name: 'SF', type: 'momentary', positions: POS_BTN },
        { name: 'S1', type: 'pot' },
        { name: 'S2', type: 'pot' },
        functionGroup(),
        ...trims(4),
    ],
    layout: { aspect: 0.857, elements: {} },
};

// EdgeTX util/hw_defs/switch_config.py:4-13, pot_config.py:4-8, targets/taranis/hal.h:1807-1815, manual page 3.
const boxer = {
    id: 'boxer',
    name: 'RadioMaster Boxer',
    edgetxBoard: 'boxer',
    inventory: [
        { name: 'SA', type: '2pos', positions: POS_2 },
        { name: 'SB', type: '3pos', positions: POS_3 },
        { name: 'SC', type: '3pos', positions: POS_3 },
        { name: 'SD', type: '2pos', positions: POS_2 },
        { name: 'SE', type: '2pos', positions: POS_2 },
        { name: 'SF', type: 'momentary', positions: POS_BTN },
        { name: 'S1', type: 'pot' },
        { name: 'S2', type: 'pot' },
        // Values and edges as the Horus 6POS
        { name: '6POS', type: '6pos', positions: POS_6, edgetxSource: 'P3', holds: true,
            edgetxValues: edgetxMultiposValues(6), edges: SIX_EDGES },
        ...trims(4),
    ],
    layout: { aspect: 0.894, elements: {} },
};

// The map also takes the generated templates and the pilot's own radios (rowTemplates.js, customRadios.js)
export const TEMPLATES = Object.fromEntries(Object.entries({ horus, gx12, pocket, tx16smk3, tx15, t15, boxer })
    .map(([id, template]) => [id, deepFreeze(template)]));

const SWITCH_TYPES = Object.freeze(['2pos', '3pos', 'momentary', '6pos']);

export function isSwitch(element) {
    return Boolean(element) && SWITCH_TYPES.includes(element.type);
}

export function isLatching(element) {
    return Boolean(element) && (element.type === '2pos' || element.type === '3pos');
}

export function findElement(template, name) {
    return template.inventory.find((e) => e.name === name) || null;
}
