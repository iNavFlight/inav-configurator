'use strict';

import { edgetxFunctionGroupValues, edgetxMultiposValues } from './ranges.js';
import { deepFreeze } from './util.js';

// Transmitter templates for the Modes & Radio Wizard. HARDWARE ONLY: no mode assignments here
// (those live in profiles.js).
//
// inventory: what EdgeTX knows - element name as EdgeTX names it, type, switch positions.
//   Switch types: '2pos', '3pos', 'momentary', '6pos'; other types: 'pot', 'slider', 'trim'.
//   edgetxSource: name of the mix source where it is not the element's own name; holds: keeps its
//   position although it is no 2- or 3-position switch; edgetxValues, edges: see ranges.js.
//   verified: false + verifyNote marks an element whose existence/behaviour is NOT confirmed;
//   using it produces an info finding. Elements without the flag are confirmed by `sources`.
// layout: presentation-neutral physical placement only, so a 2D drawing or a 3D avatar can be
//   built on it. Per element: face ('front' or 'top' = shoulder), side ('left'/'right'), x/y
//   normalised 0..1 on that face as seen by the pilot, optional orient ('h'/'v') and len
//   (normalised travel of sliders/trims), points (multi-button elements), or position: null when
//   the physical place is unknown. All positions are ESTIMATES (see sources.layout); outline, decor
//   (screen, sticks) and colours are not part of a template.

const POS_2 = Object.freeze(['Up', 'Down']);
export const POS_3 = Object.freeze(['Up', 'Mid', 'Down']);
const POS_BTN = Object.freeze(['Released', 'Pressed']);
const POS_6 = Object.freeze(['1', '2', '3', '4', '5', '6']);

const horus = {
    formatVersion: 1,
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
        // Knob with six detents (X10) or six buttons (TX16S), EdgeTX type "Multipos Switch". Edges in the
        // middle between what ExpressLRS Hybrid, Wide and Full Res make of two neighbours, 50 us or more
        // from each: Hybrid sends steps 2 and 5 as 1275 and 1725 us, the others as 1193 and 1808 us.
        { name: '6POS', type: '6pos', positions: POS_6, edgetxSource: 'P2', holds: true,
            edgetxValues: edgetxMultiposValues(6), edges: [900, 1100, 1325, 1500, 1675, 1900, 2100] },
        { name: 'S2', type: 'pot' },
        { name: 'LS', type: 'slider' },
        { name: 'RS', type: 'slider' },
        { name: 'T1', type: 'trim' }, { name: 'T2', type: 'trim' }, { name: 'T3', type: 'trim' },
        { name: 'T4', type: 'trim' }, { name: 'T5', type: 'trim' }, { name: 'T6', type: 'trim' },
    ],
    layout: {
        aspect: 0.67,
        elements: {
            // Shoulder as checked on a real X10S: SE/SG outside at the front edge
            // of the top face, SF/SH inside near the rear (bottom side of the radio). Depth values
            // still estimated.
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
    sources: {
        inventory: 'SA-SE, SG 3-pos, SF 2-pos, SH momentary: EdgeTX v2.12.5 radio/util/hw_defs/switch_config.py:708-719. Pots/sliders: targets/horus/hal.h:433-455,499-501 (POT1-3, SLIDER1-2). 6POS: input P2, default type MULTIPOS on x10, x10express and tx16s (radio/util/hw_defs/pot_config.py:196-202, 254-267), shown as 6POS on all three (legacy_names.py:5, 34-40); six detents checked on a real X10S Express with EdgeTX 2.12.6. 6 trims: targets/horus/board.h:141 (NUM_TRIMS 6).',
        layout: 'ESTIMATED from the description of the IFWG X10S Express photo (shoulder SE/SF left, SG/SH right, front SA/SB left, SC/SD right, three knobs top centre, side sliders, trims at the sticks). No measurement. T1-T4 trim placement guessed (T1/T4 below sticks, T2/T3 beside). T5/T6 exist in EdgeTX, physical place unknown. Check against the real Horus.',
    },
};

const gx12 = {
    formatVersion: 1,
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
        // The six front buttons 1..6 are EdgeTX custom function switches SW1..SW6. In the EdgeTX
        // default they form group 1 with "always on" = a 6-position radio-button switch; the mix
        // source of the group is "GR1" (see sources.inventory).
        { name: 'GR1', type: '6pos', positions: POS_6, edgetxValues: edgetxFunctionGroupValues(6, true) },
        { name: 'T1', type: 'trim' }, { name: 'T2', type: 'trim' }, { name: 'T3', type: 'trim' }, { name: 'T4', type: 'trim' },
    ],
    layout: {
        aspect: 0.813,
        elements: {
            // Shoulder (face 'top', y 0 = front edge, 1 = rear edge): SB, SG next to the screen, SE at the rear.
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
    sources: {
        inventory: 'Manual A1.8 page 1 (labels: SB/SC/SE/SF 3-Position, SA/SD/SG/SH Button, S1/S2 Slider, P1/P2 Dial, T1-T4 Trim, 6 Pos Buttons). EdgeTX v2.12.5 targets/taranis/hal.h:1735-1750 confirms 2 pots + 2 sliders on GX12. The manual calls S1/S2 sliders, the bottom dials P1/P2; EdgeTX shows the same names (radio/util/hw_defs/legacy_names.py:683-710), its mix sources see knobs.js. 6 buttons: EdgeTX v2.12.5 targets/taranis/CMakeLists.txt:325 FUNCTION_SWITCHES on GX12, hal.h:1305-1340 pins SI..SN as custom switches 0..5, named SW1..SW6 (radio/util/hw_defs/hal_switches.py:131-137); SA/SD are custom switches 7/6 (hal.h:648, :906). Default per new model: SW1..SW6 2POS in group 1, group always on, SW1 starts on; SA/SD GLOBAL (model_init.cpp:105-131). Group mix source GR1 (yaml_datastructs_funcs.cpp:223-229, mixer.cpp:460-481).',
        layout: 'Read by eye from the maker\'s product photos (radiomasterrc.com), as in drawings/gx12.js: front from the straight front view; shoulder depth from the side view with the printed names SB, SG, SE, x from the view of the back, right side mirrored. Names checked against the manual figure. Trim assignment as labelled on the radio.',
    },
};

const pocket = {
    formatVersion: 1,
    id: 'pocket',
    name: 'RadioMaster Pocket',
    edgetxBoard: 'pocket',
    inventory: [
        { name: 'SA', type: '2pos', positions: POS_2 },
        { name: 'SB', type: '3pos', positions: POS_3 },
        { name: 'SC', type: '3pos', positions: POS_3 },
        { name: 'SD', type: '2pos', positions: POS_2 },
        // EdgeTX type TOGGLE: a push button, -1024 released / +1024 pressed (ranges.js).
        { name: 'SE', type: 'momentary', positions: POS_BTN },
        { name: 'S1', type: 'pot' },
        { name: 'T1', type: 'trim' }, { name: 'T2', type: 'trim' }, { name: 'T3', type: 'trim' }, { name: 'T4', type: 'trim' },
    ],
    layout: {
        aspect: 0.62,
        elements: {
            // Shoulder (face 'top', y 0 = front edge, 1 = rear edge).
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
    sources: {
        inventory: 'EdgeTX v2.12.5: target PCB X7, PCBREV POCKET, no FUNCTION_SWITCHES (targets/taranis/CMakeLists.txt:99-108, 342-356, 563-565). Switch defaults SA 2POS, SB 3POS, SE TOGGLE, SD 2POS, SC 3POS (radio/util/hw_defs/switch_config.py:754-762, same in v2.12.6 :773-781). Pins: SA one pin PC13 (targets/taranis/hal.h:643-645), SB two pins PE15/PA5 via the PCBX7 branch (hal.h:759-763), SC two pins PE00/PD11 (hal.h:801-805), SD one pin PE08 (hal.h:879-881), SE one pin PE07 (hal.h:947-949); no SF/SG/SH (hal.h:1046, 1098, 1113). Pot: POT1 pin PB.00 defined, POT2 pin left out for the Pocket (hal.h:1797-1810), input P1 shown as S1, YAML name POT1 (radio/util/hw_defs/legacy_names.py:1177-1207, :1200-1206); on the radio a thumb wheel at the rear of the right shoulder, named S1 in the rear figure of the maker\'s quick start guide (Pocket_User_Manual.pdf page 3). 4 trims: targets/taranis/board.h:372-376 (NUM_TRIMS 4).',
        layout: 'ESTIMATED, used only without a drawing (js/radioSetup/drawings/pocket.js has the places read from photos and figures): all five switches on the shoulder, left SA/SB/SE, right SC/SD, after the EdgeTX display grid (switch_config.py:754-762, column 0 SA SB SE, column 1 SD SC); the grid is the order on the radio screen, not the physical order. Trims: horizontal below the sticks, vertical on the inner side, T1-T4 in EdgeTX stick order (Rud, Ele, Thr, Ail), guessed. Only S1 is read from a figure (quick start guide page 3, rear view). Check against the real Pocket.',
    },
};

// --- Beta transmitters. Facts: EdgeTX v2.12.6 (commit d218bfef; paths relative to radio/). The places come from the drawings (drawings/<row>.js); these
// templates have no layout estimate of their own (an empty layout is only used without a drawing).
// Element names are those printed on the radio, as the drawings label them; knob sources see knobs.js.

// Six RGB function buttons SW1..SW6, EdgeTX default of a new model group 1 "always on", SW1 on
// (src/model_init.cpp:105-131); mix source GR1 with the values of the GX12 group (src/mixer.cpp:459-482).
const functionGroup = () => ({ name: 'GR1', type: '6pos', positions: POS_6, edgetxValues: edgetxFunctionGroupValues(6, true) });
const trims = (n) => Array.from({ length: n }, (_, i) => ({ name: `T${i + 1}`, type: 'trim' }));
const DRAWN = 'Places: the drawing of the row (js/radioSetup/drawings/). No estimate of their own.';

const tx16smk3 = {
    formatVersion: 1,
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
        // Before SG and SH on purpose: channelMap() hands out the channels in inventory order, so the six
        // buttons get a channel up to CH12 that ExpressLRS 12ch still sends; SG/SH come after.
        functionGroup(),
        { name: 'SG', type: '3pos', positions: POS_3 },
        // A push button on the radio (quick start guide 1.4 page 1), set up as 2POS by EdgeTX: both send
        // -1024 released / +1024 pressed (mixer.cpp:335-345, 452-454), so radio.yml may say either.
        { name: 'SH', type: 'momentary', positions: POS_BTN, edgetxTypes: ['TOGGLE', '2POS'] },
        { name: 'S1', type: 'pot' },
        { name: 'S2', type: 'pot' },
        { name: 'LS', type: 'slider' },
        { name: 'RS', type: 'slider' },
        ...trims(6),
    ],
    layout: { aspect: 1.077, elements: {} },
    sources: {
        inventory: 'EdgeTX v2.12.6: SA-SE, SG 3POS, SF 2POS, SH 2POS (util/hw_defs/switch_config.py:562-581, targets/tx16smk3/hal.h:136-220); SH is a push button on the radio (quick start guide 1.4 page 1). SI/SJ optional, default NONE: left out. Swappable switch panels (SF 3-pos / SE 2-pos, SH 3-pos / SG 2-pos) exist; their ports are not documented, a changed type is caught by the SD card check (radioSd.js). Pots S1 = P1, S2 = P2 (with detent), sliders LS = SL1, RS = SL2 (util/hw_defs/pot_config.py:207-214, legacy_names.py:93-150). SW1..SW6 RGB function buttons, customSwitches with colours (storage/yaml/yaml_datastructs_tx16smk3.cpp:913-925, 999-1000; targets/tx16smk3/CMakeLists.txt:31-32). 6 trims. The Max has the same board (other gimbals and grips, oscarliang.com, secondary source).',
        layout: DRAWN,
    },
};

// TX15 and the Jumper T15 share their EdgeTX controls (SA-SD 3POS, SE 2POS, SF TOGGLE, SW1..SW6, two
// pots, util/hw_defs/switch_config.py:268-, 438-, 453-, 518-532). They differ in the names of the front
// switches (drawings/tx15.js, t15.js): TX15 SA SB | SC SD, Jumper T15 SA SC | SD SB, outer ones first.
const tx15 = {
    formatVersion: 1,
    id: 'tx15',
    name: 'RadioMaster TX15',
    edgetxBoard: 'tx15',
    inventory: [
        { name: 'SA', type: '3pos', positions: POS_3 },
        { name: 'SB', type: '3pos', positions: POS_3 },
        { name: 'SC', type: '3pos', positions: POS_3 },
        { name: 'SD', type: '3pos', positions: POS_3 },
        // Shoulder buttons on 3-position ports: SE latching (2POS), SF momentary (TOGGLE). A 3-position module
        // can replace either one; radio.yml then says 3POS and the SD card check stops the write.
        { name: 'SE', type: '2pos', positions: POS_2 },
        { name: 'SF', type: 'momentary', positions: POS_BTN },
        { name: 'S1', type: 'pot' },
        { name: 'S2', type: 'pot' },
        functionGroup(),
        ...trims(4),
    ],
    layout: { aspect: 0.913, elements: {} },
    sources: {
        inventory: 'EdgeTX v2.12.6: SA-SD 3POS, SE 2POS "latching button", SF TOGGLE "momentary button", both on 3-position ports, 3-position modules optional (util/hw_defs/switch_config.py:518-532, targets/tx15/hal.h:150-179, manual V1.5 page 1). SW1..SW6 RGB, customSwitches with colours (storage/yaml/yaml_datastructs_tx15.cpp:912, 998-999). Pots S1 = P1, S2 = P2 without detent (pot_config.py:174-177), no sliders, 4 trims. The Max has the same board.',
        layout: DRAWN,
    },
};

const t15 = {
    formatVersion: 1,
    id: 't15',
    name: 'Jumper T15 / T15 Pro / T15-H7',
    // Schema of the plain T15; the Pro and the H7 store the function buttons with colours, the generator
    // takes the board of the chosen row (edgetxModel.js modelBoard()).
    edgetxBoard: 't15',
    inventory: [
        // ASSUMPTION: EdgeTX sets up SA-SD as 3POS on all three boards (switch_config.py:268-, 438-, 453-); which of
        // them is physically a 2-position switch is not proven (no Jumper manual found; oscarliang.com says one
        // 2-position and one 3-position per side, against EdgeTX). A 3-position slot with a 2-position switch only
        // loses Mid; a type set differently in radio.yml is caught by the SD card check (radioSd.js).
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
    sources: {
        inventory: 'EdgeTX v2.12.6, boards t15, t15pro, t15h7 with the same controls: SA-SD 3POS, SE 2POS, SF TOGGLE, SW1..SW6 (util/hw_defs/switch_config.py:268-, 438-, 453-), S1 = P1, S2 = P2 with detent (pot_config.py:147-150, 178-185), 4 trims. customSwitches without colour fields on t15 (storage/yaml/yaml_datastructs_t15.cpp:896-903, targets/horus/CMakeLists.txt:61-64 without RGB), with colours on t15pro and t15h7 (yaml_datastructs_t15pro.cpp:911-, t15h7.cpp:911-). Physical kind of SA-SD not proven (see inventory).',
        layout: DRAWN,
    },
};

const boxer = {
    formatVersion: 1,
    id: 'boxer',
    name: 'RadioMaster Boxer',
    edgetxBoard: 'boxer',
    inventory: [
        { name: 'SA', type: '2pos', positions: POS_2 },
        { name: 'SB', type: '3pos', positions: POS_3 },
        { name: 'SC', type: '3pos', positions: POS_3 },
        { name: 'SD', type: '2pos', positions: POS_2 },
        { name: 'SE', type: '2pos', positions: POS_2 },          // latching shoulder button
        { name: 'SF', type: 'momentary', positions: POS_BTN },   // momentary shoulder button
        { name: 'S1', type: 'pot' },
        { name: 'S2', type: 'pot' },
        // Six buttons above the screen, EdgeTX input P3 "multipos_switch" with six positions, calibrated in the
        // factory; values and edges as the Horus 6POS.
        { name: '6POS', type: '6pos', positions: POS_6, edgetxSource: 'P3', holds: true,
            edgetxValues: edgetxMultiposValues(6), edges: [900, 1100, 1325, 1500, 1675, 1900, 2100] },
        ...trims(4),
    ],
    layout: { aspect: 0.894, elements: {} },
    sources: {
        inventory: 'EdgeTX v2.12.6: SA 2POS, SB 3POS, SC 3POS, SD 2POS, SE 2POS ("latching switch"), SF TOGGLE ("momentary"); no function buttons (util/hw_defs/switch_config.py:4-13, targets/taranis/hal.h; manual page 3). S1 = P1, S2 = P2 with detent, 6POS = P3 multipos_switch, 6 positions, calibrated in the factory (targets/taranis/hal.h:1807-1815, 1916-1919; pot_config.py:4-8; legacy name 6POS legacy_names.py:654-). 4 trims; model schema 128x64 like the Pocket (targets/taranis/CMakeLists.txt:290-298, storage/yaml/yaml_datastructs.cpp).',
        layout: DRAWN,
    },
};

// Every built-in template is frozen; the map itself also takes the pilot's own radios, which only
// customRadios.js registerCustomRadios() adds and removes (after the built-ins, which keep their order).
export const TEMPLATES = Object.fromEntries(Object.entries({ horus, gx12, pocket, tx16smk3, tx15, t15, boxer })
    .map(([id, template]) => [id, deepFreeze(template)]));

export const SWITCH_TYPES = Object.freeze(['2pos', '3pos', 'momentary', '6pos']);

export function isSwitch(element) {
    return Boolean(element) && SWITCH_TYPES.includes(element.type);
}

// Latching = holds its position without the pilot holding it.
export function isLatching(element) {
    return Boolean(element) && (element.type === '2pos' || element.type === '3pos');
}

export function findElement(template, name) {
    return template.inventory.find((e) => e.name === name) || null;
}
