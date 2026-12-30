'use strict';

// Transmitters of the Modes & Radio Wizard's dropdown: every EdgeTX v2.12.5 target with two
// gimbals, except surface (pistol) radios and the reduced four-switch radios. Pure data plus
// lookups; no DOM, nothing sent anywhere.
//
// Source: EdgeTX v2.12.5 (0ebe2e98b2085e2251ad6773b26c8a7ab8dd3e99):
//   board    FLAVOUR of the target (radio/src/targets/<target>/CMakeLists.txt), written as
//             "board:" into RADIO/radio.yml (yaml_datastructs_funcs.cpp:64-68, w_board). A row
//             with several variants accepts each of their boards.
//   label     trade name (fw.json, else companion/src/firmwares/boards.cpp getBoardName).
//   family    YAML schema yaml_datastructs_<family>.cpp (radio/src/storage/yaml/CMakeLists.txt).
//   switches  physical switches with the default type of radio/util/hw_defs/switch_config.py
//             (TOGGLE = momentary), then the customisable function buttons as SWn:FS; empty
//             retrofit slots left out. pots: pots, sliders, 6-position elements (MULTIPOS).
//   color     colour LCD (GUI_DIR colorlcd) or black-and-white.
//   template  key of TEMPLATES (templates.js) the wizard draws and writes for this row, or null.
//             A row has a template only when every one of its boards is in
//             TEMPLATE_RADIO_BOARDS of that template (radioSd.js), so the SD card check accepts
//             it. The X10 row has the id 'horus', the key of its template.
//   variantOf id of the row this one is the same radio of, with other switches fitted (same board); only on such a row.
//             Its template is made from that row's (rowTemplates.js variantTemplate()).
// Left out: mt12, nb4p (surface radios, SURFACE_RADIO); commando8, lr3pro, t8, tlite, tlitef4,
// xlite (four switches only); h17 (no hand-held transmitter: cockpit controls without gimbals).
// x9e also covers the x9e-hall build (same FLAVOUR, other sticks).
// pl18ev: without SI and SJ of switch_config.py, the firmware has no input for them (targets/pl18/hal.h v2.12.6).
// n14 (BETAFPV NexRadio 14) is no v2.12.5 target: it comes with EdgeTX 3.0 (v3.0.0-rc2 651ae129, targets/n14/
// CMakeLists.txt:37 FLAVOUR, boards/hw_defs/n14.json for switches and pots). SF is a momentary lever (maker's manual,
// "SF Momentary Switch"), so TOGGLE here although n14.json gives 2POS: never a latching role on it.
// Order: maker, then name.

import { deepFreeze } from './util.js';

const POS3_8 = ['SA:3POS', 'SB:3POS', 'SC:3POS', 'SD:3POS', 'SE:3POS', 'SF:2POS', 'SG:3POS', 'SH:TOGGLE'];
const FS6 = ['SW1:FS', 'SW2:FS', 'SW3:FS', 'SW4:FS', 'SW5:FS', 'SW6:FS'];
const T15_SWITCHES = ['SA:3POS', 'SB:3POS', 'SC:3POS', 'SD:3POS', 'SE:2POS', 'SF:TOGGLE', ...FS6];

function radio(id, maker, label, template, family, color, variants, switches, pots) {
    return {
        id,
        maker,
        label,
        template,
        family,
        color,
        variants: variants.map(([board, variantLabel]) => ({ board, label: variantLabel })),
        switches,
        pots,
    };
}

export const RADIOS = deepFreeze([
    radio('n14', 'BETAFPV', 'BETAFPV NexRadio 14', null, 'n14', false, [['n14', 'BETAFPV NexRadio 14']],
        ['SA:3POS', 'SB:3POS', 'SC:3POS', 'SD:3POS', 'SE:2POS', 'SF:TOGGLE'], ['P1:POT', 'P2:POT', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('f16', 'Fatfish', 'Fatfish F16', null, 'f16', true, [['f16', 'Fatfish F16']],
        POS3_8, ['P1:POT_CENTER', 'P2:MULTIPOS', 'P3:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('el18', 'FlySky', 'FlySky EL18', null, 'pl18', true, [['el18', 'FlySky EL18']],
        ['SA:2POS', 'SB:3POS', 'SC:3POS', 'SD:2POS', 'SE:2POS', 'SF:3POS', 'SG:3POS', 'SH:TOGGLE'], ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('nv14', 'FlySky', 'FlySky NV14', null, 'nv14', true, [['nv14', 'FlySky NV14']],
        ['SA:2POS', 'SB:3POS', 'SC:TOGGLE', 'SD:2POS', 'SE:TOGGLE', 'SF:3POS', 'SG:3POS', 'SH:TOGGLE'], ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('pa01', 'FlySky', 'FlySky PA01', null, 'pa01', true, [['pa01', 'FlySky PA01']],
        ['SA:2POS', 'SB:3POS', 'SC:3POS', 'SD:TOGGLE', 'SE:TOGGLE', 'SF:TOGGLE', 'SW1:FS', 'SW2:FS', 'SW3:FS', 'SW4:FS'], ['SL1:SLIDER', 'SL2:SLIDER']),
    radio('pl18', 'FlySky', 'FlySky PL18', null, 'pl18', true, [['pl18', 'FlySky PL18']],
        ['SA:2POS', 'SB:3POS', 'SC:2POS', 'SD:3POS', 'SE:3POS', 'SF:2POS', 'SG:3POS', 'SH:TOGGLE'],
        ['P1:POT', 'P2:POT', 'P3:POT', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('pl18ev', 'FlySky', 'FlySky PL18EV', null, 'pl18', true, [['pl18ev', 'FlySky PL18EV']],
        ['SA:2POS', 'SB:3POS', 'SC:2POS', 'SD:3POS', 'SE:3POS', 'SF:2POS', 'SG:3POS', 'SH:3POS'],
        ['P1:POT_CENTER', 'P2:POT', 'P3:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER', 'EXT1:POT_CENTER', 'EXT2:POT_CENTER', 'EXT3:MULTIPOS', 'EXT4:MULTIPOS']),
    radio('pl18u', 'FlySky', 'FlySky PL18U', null, 'pl18u', true, [['pl18u', 'FlySky PL18U']],
        ['SA:3POS', 'SB:3POS', 'SC:3POS', 'SD:3POS', 'SE:3POS', 'SF:3POS', 'SG:3POS', 'SH:TOGGLE'],
        ['P1:POT', 'P2:POT', 'P3:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('st16', 'FlySky', 'FlySky ST16', null, 'st16', true, [['st16', 'FlySky ST16']],
        ['SA:2POS', 'SB:3POS', 'SC:3POS', 'SD:2POS', 'SE:2POS', 'SF:2POS', 'SG:TOGGLE', 'SH:TOGGLE', 'SI:TOGGLE', 'SJ:TOGGLE', ...FS6],
        ['P1:POT', 'P2:POT', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('horus', 'FrSky', 'FrSky Horus X10/X10S (Express)', 'horus', 'x10', true,
        [['x10', 'FrSky Horus X10/X10S'], ['x10express', 'FrSky Horus X10/X10S Express']],
        POS3_8, ['P1:POT', 'P2:MULTIPOS', 'P3:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('x12s', 'FrSky', 'FrSky Horus X12S', null, 'x10', true, [['x12s', 'FrSky Horus X12S']],
        POS3_8, ['P1:POT', 'P2:MULTIPOS', 'P3:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER', 'SL3:SLIDER', 'SL4:SLIDER']),
    radio('xlites', 'FrSky', 'FrSky Taranis X-Lite S/PRO', null, 'xlites', false, [['xlites', 'FrSky Taranis X-Lite S/PRO']],
        ['SA:3POS', 'SC:3POS', 'SE:TOGGLE', 'SB:2POS', 'SD:2POS', 'SF:TOGGLE'], ['P1:POT', 'P2:POT']),
    radio('x7', 'FrSky', 'FrSky Taranis X7/X7S (Access)', null, '128x64', false,
        [['x7access', 'FrSky QX7 Access'], ['x7', 'FrSky Taranis X7/X7S']],
        ['SA:3POS', 'SB:3POS', 'SF:2POS', 'SC:3POS', 'SD:3POS', 'SH:TOGGLE'], ['P1:POT', 'P2:POT_CENTER']),
    radio('x9lite', 'FrSky', 'FrSky Taranis X9-Lite', null, '128x64', false, [['x9lite', 'FrSky Taranis X9-Lite']],
        ['SA:3POS', 'SB:3POS', 'SD:2POS', 'SC:3POS', 'SE:TOGGLE'], ['P1:POT_CENTER']),
    radio('x9lites', 'FrSky', 'FrSky Taranis X9-Lite S', null, '128x64', false, [['x9lites', 'FrSky Taranis X9-Lite S']],
        ['SA:3POS', 'SB:3POS', 'SD:2POS', 'SF:TOGGLE', 'SC:3POS', 'SE:TOGGLE', 'SG:TOGGLE'], ['P1:POT_CENTER']),
    radio('x9d', 'FrSky', 'FrSky Taranis X9D / X9D+', null, 'x9d', false,
        [['x9d+', 'FrSky Taranis X9D+'], ['x9d', 'FrSky Taranis X9D']],
        ['SA:3POS', 'SB:3POS', 'SE:3POS', 'SF:2POS', 'SC:3POS', 'SD:3POS', 'SG:3POS', 'SH:TOGGLE'],
        ['P1:POT_CENTER', 'P2:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('x9d+2019', 'FrSky', 'FrSky Taranis X9D+ 2019', null, 'x9dp2019', false, [['x9d+2019', 'FrSky Taranis X9D+ 2019']],
        ['SA:3POS', 'SB:3POS', 'SE:3POS', 'SF:2POS', 'SI:TOGGLE', 'SC:3POS', 'SD:3POS', 'SG:3POS', 'SH:TOGGLE'],
        ['P1:POT_CENTER', 'P2:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('x9e', 'FrSky', 'FrSky Taranis X9E', null, 'x9e', false, [['x9e', 'FrSky Taranis X9E']],
        ['SA:3POS', 'SB:3POS', 'SE:3POS', 'SF:2POS', 'SC:3POS', 'SD:3POS', 'SH:3POS', 'SG:TOGGLE'],
        ['P1:POT_CENTER', 'P2:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER', 'SL3:SLIDER', 'SL4:SLIDER']),
    radio('v12', 'HelloRadioSky', 'HelloRadioSky V12', null, 'v12', true, [['v12', 'HelloRadioSky V12']],
        ['SA:2POS', 'SB:3POS', 'SC:3POS', 'SD:TOGGLE', ...FS6], ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('v14', 'HelloRadioSky', 'HelloRadioSky V14 / V14LCD', null, '128x64', false,
        [['v14', 'HelloRadioSky V14'], ['v14lcd', 'HelloRadioSky V14LCD']],
        ['SA:TOGGLE', 'SB:3POS', 'SE:2POS', 'SC:3POS', 'SD:TOGGLE', 'SF:TOGGLE'], ['P1:POT_CENTER', 'P2:POT_CENTER', 'P3:MULTIPOS']),
    radio('v15', 'HelloRadioSky', 'HelloRadioSky V15', null, 'v15', true, [['v15', 'HelloRadioSky V15']],
        ['SA:3POS', 'SB:3POS', 'SC:3POS', 'SD:3POS', 'SE:2POS', 'SF:TOGGLE', ...FS6], ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('v16', 'HelloRadioSky', 'HelloRadioSky V16', null, 'x10', true, [['v16', 'HelloRadioSky V16']],
        POS3_8, ['P1:POT_CENTER', 'P2:MULTIPOS', 'P3:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('c14', 'iFlight', 'iFlight Commando 14', null, 'c14', true, [['c14', 'iFlight Commando 14']],
        ['SA:3POS', 'SB:3POS', 'SC:3POS', 'SD:3POS', 'SE:2POS', 'SF:2POS'], ['P1:POT', 'P2:POT', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('bumblebee', 'Jumper', 'Jumper Bumblebee', null, '128x64', false, [['bumblebee', 'Jumper Bumblebee']],
        ['SA:3POS', 'SC:TOGGLE', 'SE:2POS', 'SG:TOGGLE', 'SB:3POS', 'SD:TOGGLE', 'SF:2POS', 'SH:TOGGLE', ...FS6],
        ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('tpro', 'Jumper', 'Jumper T-Pro', null, 'tpro', false, [['tpro', 'Jumper T-Pro']],
        ['SA:3POS', 'SC:TOGGLE', 'SB:3POS', 'SD:TOGGLE', ...FS6], ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('tpros', 'Jumper', 'Jumper T-Pro S', null, '128x64', false, [['tpros', 'Jumper T-Pro S']],
        ['SA:3POS', 'SC:TOGGLE', 'SE:2POS', 'SB:3POS', 'SD:TOGGLE', 'SF:2POS'], ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('tprov2', 'Jumper', 'Jumper T-Pro V2', null, '128x64', false, [['tprov2', 'Jumper T-Pro V2']],
        ['SA:3POS', 'SC:TOGGLE', 'SE:2POS', 'SB:3POS', 'SD:TOGGLE', 'SF:2POS', ...FS6], ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('t12', 'Jumper', 'Jumper T12', null, 'xlite', false, [['t12', 'Jumper T12']],
        ['SA:3POS', 'SB:3POS', 'SG:2POS', 'SC:3POS', 'SD:3POS', 'SH:2POS'], ['P1:POT', 'P2:POT']),
    radio('t12max', 'Jumper', 'Jumper T12 MAX', null, '128x64', false, [['t12max', 'Jumper T12 MAX']],
        ['SA:2POS', 'SC:3POS', 'SE:2POS', 'SB:2POS', 'SD:3POS', 'SF:2POS'], ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('t14', 'Jumper', 'Jumper T14', null, '128x64', false, [['t14', 'Jumper T14']],
        ['SA:2POS', 'SC:3POS', 'SE:2POS', 'SB:2POS', 'SD:3POS', 'SF:TOGGLE'], ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('t15', 'Jumper', 'Jumper T15', 't15', 't15', true, [['t15', 'Jumper T15']],
        T15_SWITCHES, ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('t15pro', 'Jumper', 'Jumper T15 Pro', 't15', 't15pro', true, [['t15pro', 'Jumper T15 Pro']],
        T15_SWITCHES, ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('t15h7', 'Jumper', 'Jumper T15-H7', 't15', 't15h7', true, [['t15h7', 'Jumper T15-H7']],
        T15_SWITCHES, ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('t16', 'Jumper', 'Jumper T16 / T18', null, 'x10', true, [['t16', 'Jumper T16'], ['t18', 'Jumper T18']],
        POS3_8, ['P1:POT_CENTER', 'P2:MULTIPOS', 'P3:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('t18h7', 'Jumper', 'Jumper T18H7', null, 't18h7', true, [['t18h7', 'Jumper T18H7']],
        [...POS3_8, ...FS6], ['P1:POT', 'P2:POT', 'P3:POT', 'P4:POT']),
    radio('t20', 'Jumper', 'Jumper T20 / T20 V2', null, 't20', false, [['t20', 'Jumper T20'], ['t20v2', 'Jumper T20 V2']],
        ['SA:2POS', 'SC:3POS', 'SE:2POS', 'SG:TOGGLE', 'SI:TOGGLE', 'SB:2POS', 'SD:3POS', 'SF:2POS', 'SH:TOGGLE', 'SJ:TOGGLE', ...FS6],
        ['P1:POT_CENTER', 'P2:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER', 'SL3:SLIDER', 'SL4:SLIDER']),
    radio('t22', 'Jumper', 'Jumper T22', null, 't22', true, [['t22', 'Jumper T22']],
        ['SA:2POS', 'SB:2POS', 'SC:3POS', 'SD:3POS', 'SE:2POS', 'SF:2POS', 'SG:TOGGLE', 'SH:TOGGLE', 'SI:TOGGLE', 'SJ:TOGGLE', 'SK:TOGGLE', 'SL:TOGGLE', ...FS6],
        ['P1:POT_CENTER', 'P2:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER', 'SL3:SLIDER', 'SL4:SLIDER']),
    radio('boxer', 'RadioMaster', 'RadioMaster Boxer', 'boxer', '128x64', false, [['boxer', 'RadioMaster Boxer']],
        ['SA:2POS', 'SB:3POS', 'SE:2POS', 'SC:3POS', 'SD:2POS', 'SF:TOGGLE'], ['P1:POT_CENTER', 'P2:POT_CENTER', 'P3:MULTIPOS']),
    radio('gx12', 'RadioMaster', 'RadioMaster GX12', 'gx12', 'gx12', false, [['gx12', 'RadioMaster GX12']],
        ['SA:TOGGLE', 'SB:3POS', 'SE:3POS', 'SG:TOGGLE', 'SC:3POS', 'SD:TOGGLE', 'SF:3POS', 'SH:TOGGLE', ...FS6],
        ['P1:POT_CENTER', 'P2:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('gx15', 'RadioMaster', 'RadioMaster GX15', null, 'gx15', true, [['gx15', 'RadioMaster GX15']],
        [...POS3_8, ...FS6], ['P1:POT_CENTER', 'P2:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('pocket', 'RadioMaster', 'RadioMaster Pocket', 'pocket', '128x64', false, [['pocket', 'RadioMaster Pocket']],
        ['SA:2POS', 'SB:3POS', 'SE:TOGGLE', 'SD:2POS', 'SC:3POS'], ['P1:POT']),
    radio('tx12', 'RadioMaster', 'RadioMaster TX12 / TX12 Mark II', null, '128x64', false,
        [['tx12mk2', 'RadioMaster TX12 Mark II'], ['tx12', 'RadioMaster TX12']],
        ['SA:TOGGLE', 'SB:3POS', 'SE:3POS', 'SC:3POS', 'SD:TOGGLE', 'SF:3POS'], ['P1:POT_CENTER', 'P2:POT_CENTER']),
    radio('tx15', 'RadioMaster', 'RadioMaster TX15', 'tx15', 'tx15', true, [['tx15', 'RadioMaster TX15']],
        T15_SWITCHES, ['P1:POT', 'P2:POT']),
    // With the maker's 3-position switches in place of the buttons SE and SF (sold as a pair and one by one; a radio with
    // only one of them sends a part of the same values)
    { ...radio('tx15-3pos', 'RadioMaster', 'RadioMaster TX15 (SE/SF 3-position)', null, 'tx15', true, [['tx15', 'RadioMaster TX15 (SE/SF 3-position)']],
        T15_SWITCHES.map((s) => (/^S[EF]:/.test(s) ? `${s.slice(0, 2)}:3POS` : s)), ['P1:POT', 'P2:POT']), variantOf: 'tx15' },
    // TX16S, TX16S MKII and TX16S MAX: one housing, the same switches and pots and one EdgeTX target tx16s (EdgeTX
    // v2.12.6 fw.json: a single target 'RadioMaster TX16S'; legacy_names.py:5), so one row with all three names.
    radio('tx16s', 'RadioMaster', 'RadioMaster TX16S / TX16S MKII / TX16S MAX', 'horus', 'x10', true, [['tx16s', 'RadioMaster TX16S / TX16S MKII / TX16S MAX']],
        POS3_8, ['P1:POT_CENTER', 'P2:MULTIPOS', 'P3:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('tx16smk3', 'RadioMaster', 'RadioMaster TX16S MK3', 'tx16smk3', 'tx16smk3', true, [['tx16smk3', 'RadioMaster TX16S MK3']],
        ['SA:3POS', 'SB:3POS', 'SC:3POS', 'SD:3POS', 'SE:3POS', 'SF:2POS', 'SG:3POS', 'SH:2POS', ...FS6],
        ['P1:POT_CENTER', 'P2:POT_CENTER', 'SL1:SLIDER', 'SL2:SLIDER']),
    radio('zorro', 'RadioMaster', 'RadioMaster Zorro', null, '128x64', false, [['zorro', 'RadioMaster Zorro']],
        ['SB:3POS', 'SA:TOGGLE', 'SE:2POS', 'SG:TOGGLE', 'SC:3POS', 'SD:TOGGLE', 'SF:2POS', 'SH:TOGGLE'], ['P1:POT', 'P2:POT']),
]);

// Row preselected when nothing valid is stored (the X10/TX16S template, as before the list).
export const DEFAULT_RADIO_ID = 'horus';

// Ethos transmitters (FrSky, and KAVAN radios running Ethos), in the dropdown as beta: the wizard writes their model
// through the Ethos simulator (ethosModel.js, ethosBoards.js) and reads none yet. Each row draws its avatar and gets a
// template without an EdgeTX file (rowTemplates.js ethosTemplate()); loading a model from the radio is refused while
// one is chosen (isEthosRadio()).
// Columns as RADIOS, with template, family and color null and no variants (no EdgeTX board, so radioForBoard() never
// finds them, the SD card check accepts none and radioModelBoard() is null), plus
//   system    'ethos'
//   targets   the Ethos firmware targets the row stands for, as the Ethos 26.2.0 release names them (components.json of
//             https://github.com/FrSkyRC/ETHOS-Feedback-Community/releases/tag/26.2.0)
//   switches  physical switches (TOGGLE = momentary button), then the function buttons as SWn:FS; pots: pots and
//             sliders, POT where no centre detent is documented. Names and types from the radios' manuals and the
//             labelled figures of the Ethos User Manual; the source of each drawing (drawings/) says what is assumed.
//             Switch types as the 26.2.1 simulators of the targets configure them (ethosBoards.js): the X20 Pro AW has
//             SG as a 2-position switch and so a row of its own, the XE SH is a 2-position switch, the KAVAN V15 has
//             SE as a 2-position switch and SF as a button. SL3 of the X20 family is S3 in the firmware (its drawing
//             names it so; drawn as the slider the photos show).
// Left out: VX10 and VX10-HD (surface radios); Horus X10, X10 Express and X12S stay EdgeTX rows above (their last
// Ethos release is 1.5).
// Order: maker, then name.
const X20_SWITCHES = [...POS3_8, 'SI:TOGGLE', 'SJ:TOGGLE'];
const X14_SWITCHES = ['SA:3POS', 'SB:3POS', 'SC:3POS', 'SD:3POS', 'SE:TOGGLE', 'SF:2POS', 'SG:TOGGLE', 'SH:TOGGLE', 'SW1:FS', 'SW2:FS', 'SW3:FS', 'SW4:FS'];
const V15_SWITCHES = ['SA:3POS', 'SB:3POS', 'SC:3POS', 'SD:3POS', 'SE:2POS', 'SF:TOGGLE', 'SG:TOGGLE', 'SH:TOGGLE', 'SW1:FS', 'SW2:FS', 'SW3:FS', 'SW4:FS'];
const X20_POTS = ['P1:POT', 'P2:POT', 'SL1:SLIDER', 'SL2:SLIDER', 'SL3:SLIDER'];

// layoutOf: the built-in template whose presets the row has too, null = none (presets.js, rowTemplates.js)
function ethos(id, maker, label, targets, switches, pots, layoutOf = null) {
    return { ...radio(id, maker, label, null, null, null, [], switches, pots), system: 'ethos', targets, layoutOf };
}

export const ETHOS_RADIOS = deepFreeze([
    ethos('x18', 'FrSky', 'FrSky Tandem X18/X18S/X18SE/X18R/X18RS', ['X18', 'X18S', 'X18R', 'X18RS'],
        [...X20_SWITCHES, ...FS6], ['P1:POT', 'P2:POT', 'SL1:SLIDER', 'SL2:SLIDER']),
    ethos('x20pro', 'FrSky', 'FrSky Tandem X20 Pro', ['X20PRO'],
        [...X20_SWITCHES, 'SK:2POS', 'SL:2POS', ...FS6], X20_POTS, 'horus'),
    ethos('x20proaw', 'FrSky', 'FrSky Tandem X20 Pro AW', ['X20PROAW'],
        [...POS3_8.map((s) => (s === 'SG:3POS' ? 'SG:2POS' : s)), 'SI:TOGGLE', 'SJ:TOGGLE', 'SK:2POS', 'SL:2POS', ...FS6], X20_POTS, 'horus'),
    ethos('x20', 'FrSky', 'FrSky Tandem X20/X20S/X20 HD', ['X20', 'X20S', 'X20HD', 'X20SHD'],
        [...X20_SWITCHES, ...FS6], X20_POTS, 'horus'),
    ethos('x20r', 'FrSky', 'FrSky Tandem X20R/X20RS', ['X20R', 'X20RS'],
        [...X20_SWITCHES, ...FS6], X20_POTS, 'horus'),
    ethos('xe', 'FrSky', 'FrSky Tandem XE/XE RS', ['XE', 'XES', 'XERS', 'XERSHD'],
        ['SA:3POS', 'SB:2POS', 'SD:3POS', 'SE:3POS', 'SH:2POS', 'SI:3POS', 'SK:3POS', 'SL:3POS', ...FS6],
        ['P1:POT', 'P2:POT', 'P3:POT', 'P4:POT', 'SL1:SLIDER', 'SL2:SLIDER', 'SL3:SLIDER', 'SL4:SLIDER']),
    ethos('twxlite', 'FrSky', 'FrSky Twin X Lite/S/RII', ['TWXLITE', 'TWXLITES', 'TWXLITERII', 'TWXLITEP'],
        ['SA:3POS', 'SB:3POS', 'SC:2POS', 'SD:2POS', 'SE:TOGGLE', 'SF:TOGGLE', 'SW1:FS', 'SW2:FS', 'SW3:FS', 'SW4:FS'], ['SL1:SLIDER', 'SL2:SLIDER']),
    ethos('x14', 'FrSky', 'FrSky Twin X14/X14S/X14RS, Turnigy T14', ['X14', 'X14S', 'X14RS', 'T14'],
        X14_SWITCHES, ['P1:POT', 'P2:POT', 'SL1:SLIDER', 'SL2:SLIDER']),
    ethos('kavan_v15', 'KAVAN', 'KAVAN V15', ['V15'],
        V15_SWITCHES, ['P1:POT', 'P2:POT', 'SL1:SLIDER', 'SL2:SLIDER']),
    ethos('kavan_v20', 'KAVAN', 'KAVAN V20/V20 Pro', ['V20', 'V20PRO'],
        [...X20_SWITCHES, ...FS6], X20_POTS),
]);

// A row of ETHOS_RADIOS: shown, nothing loaded, saved or written for it
export function isEthosRadio(id) {
    return ETHOS_RADIOS.some((r) => r.id === id);
}

// Rows of the pilot's own radios (customRadios.js registerCustomRadios()): { id, maker: '', label, template (= id),
// family, color, variants (the board of its radio.yml, or none), switches: [], pots: [], custom: true }. They are no
// part of RADIOS (the EdgeTX targets above) but are found by id like its rows.
let customRows = Object.freeze([]);

// Rows of RADIOS and ETHOS_RADIOS without a template of their own for which rowTemplates.js registerRowTemplates() made
// one: its id is the row's id. The column template of RADIOS stays null for them (it names the hand-made templates only).
let generatedIds = new Set();

export function setGeneratedTemplateIds(ids) {
    generatedIds = new Set(ids || []);
}

export function setCustomRadioRows(rows) {
    customRows = deepFreeze((rows || []).map((row) => ({ ...row, variants: row.variants.map((v) => ({ ...v })) })));
}

export function radioById(id) {
    return RADIOS.find((r) => r.id === id) || ETHOS_RADIOS.find((r) => r.id === id) || customRows.find((r) => r.id === id) || null;
}

// Row of a board as RADIO/radio.yml names it (case-insensitive, surrounding blanks ignored), or
// null for a board not in the dropdown (unknown or left out, see above). Where a board has several rows (variantOf): the
// one with the template templateId, else the radio as delivered.
export function radioForBoard(board, templateId = null) {
    if (typeof board !== 'string') return null;
    const wanted = board.trim().toLowerCase();
    if (!wanted) return null;
    const rows = RADIOS.filter((r) => r.variants.some((v) => v.board === wanted));
    return rows.find((r) => templateId && radioTemplateId(r.id) === templateId) || rows.find((r) => !r.variantOf) || null;
}

// TEMPLATES key of a row: its own template, else the one made for it (rowTemplates.js); null for an unknown row or a
// row without either.
export function radioTemplateId(id) {
    const found = radioById(id);
    if (!found) return null;
    return found.template || (generatedIds.has(found.id) ? found.id : null);
}

// Board the wizard makes the model file for when this row is chosen: its first variant. The variants of one row
// read the same file (edgetxModel.js modelBoard(); x10 and x10express both the x10 schema). null without a template.
export function radioModelBoard(id) {
    const found = radioById(id);
    return found && radioTemplateId(id) && found.variants.length ? found.variants[0].board : null;
}
