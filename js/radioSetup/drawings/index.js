'use strict';

// Avatar drawings of the transmitters in the dropdown (radios.js RADIOS and ETHOS_RADIOS), one file per housing: the id of
// its row with '+' written as '_'. Pure data in units of 1 % of the housing width, drawn by js/radioAvatarSvg.js.
// null = not drawn yet. Own simplified line drawings, no logos, lettering or brand ornaments.
//
//   source    where shape and places come from
//   front     { height, behind, body, details, sticks, trims }, x 0..100, y 0 = upper edge, downwards
//   top       shoulder, { depth, behind, body, details }, y 0 = front edge at the sticks, depth = rear
//             (drawn with the rear edge up; a body may reach below 0 to close behind the front face);
//             null: nothing to operate on the shoulder, the avatar then has the front view only
//   body      path of the housing without antenna, handle or a screen standing above it; behind / details: shapes below / on it, in drawing order:
//             { role, d | rect: [x, y, w, h, r] | circle: [x, y, r] | line: [x1, y1, x2, y2], rot, mirror }
//             role: SHAPE_ROLES of js/radioAvatarSvg.js; rot: rect turned by degrees, clockwise on the
//             front, counterclockwise on the shoulder; mirror: also drawn mirrored at x = 50;
//             d: absolute commands M L H V Q C Z only
//   sticks    left and right gimbal { x, y, r }
//   trims     { x, y, orient: 'h' | 'v' | 'pad', len, rot, name }; name only as printed on the radio
//   controls  every switch, function button and pot of the radios.js row by its name there:
//             { face, x, y, basis } plus, where it applies,
//             label       name on the radio or in EdgeTX, if it differs
//             on          'rear' | 'side': sits on that side of the housing, (x, y) is the place on the
//                         rear edge of the shoulder or on the outline next to it;
//                         'trim': the switch is pressed on a trim, (x, y) is the place of that trim;
//                         'stick': at the end of a stick, (x, y) lies on its gimbal
//             form        'button': flat latching push button (2-position switch);
//                         'wheel': thumb wheel or lever (pot, slider) of size [w, h]
//             r           knob radius; orient ('h' | 'v') and len: slider; rot: turned, clockwise as seen
//             points      6-position element made of buttons: [[x, y], ...] instead of x, y
//             verified    false: the place is proven, which EdgeTX name belongs to it is not; drawn with the
//                         "not verified" mark. The same mark comes from the template's element
//             side        callout column 'left' | 'right'; sym: [x, y] centre of the symbol. Only where
//                         the automatic choice is not good
//             basis: 'photo' | 'manual' | 'checked' (on a real radio); a place nobody can show is { basis: 'unknown' }.

import r_n14 from './n14.js';
import r_f16 from './f16.js';
import r_el18 from './el18.js';
import r_pa01 from './pa01.js';
import r_pl18 from './pl18.js';
import r_pl18ev from './pl18ev.js';
import r_pl18u from './pl18u.js';
import r_st16 from './st16.js';
import r_horus from './horus.js';
import r_x12s from './x12s.js';
import r_xlites from './xlites.js';
import r_x7 from './x7.js';
import r_x9lite from './x9lite.js';
import r_x9d from './x9d.js';
import r_x9d_2019 from './x9d_2019.js';
import r_x9e from './x9e.js';
import r_v12 from './v12.js';
import r_v14 from './v14.js';
import r_v15 from './v15.js';
import r_v16 from './v16.js';
import r_c14 from './c14.js';
import r_bumblebee from './bumblebee.js';
import r_tpro from './tpro.js';
import r_tpros from './tpros.js';
import r_t12 from './t12.js';
import r_t12max from './t12max.js';
import r_t14 from './t14.js';
import r_t15 from './t15.js';
import r_t15pro from './t15pro.js';
import r_t16 from './t16.js';
import r_t18h7 from './t18h7.js';
import r_t20 from './t20.js';
import r_t22 from './t22.js';
import r_boxer from './boxer.js';
import r_gx12 from './gx12.js';
import r_gx15 from './gx15.js';
import r_pocket from './pocket.js';
import r_tx12 from './tx12.js';
import r_tx15 from './tx15.js';
import r_tx16s from './tx16s.js';
import r_tx16smk3 from './tx16smk3.js';
import r_zorro from './zorro.js';
import r_x18 from './x18.js';
import r_x20pro from './x20pro.js';
import r_x20 from './x20.js';
import r_x20r from './x20r.js';
import r_xe from './xe.js';
import r_twxlite from './twxlite.js';
import r_x14 from './x14.js';
import r_kavan_v15 from './kavan_v15.js';
import r_kavan_v20 from './kavan_v20.js';
import { deepFreeze } from '../util.js';

// The TX15 with 3-position switches for its shoulder buttons: SE is no push button there
const { form: _button, ...tx15Lever } = r_tx15.controls.SE;
const r_tx15_3pos = { ...r_tx15, controls: { ...r_tx15.controls, SE: tx15Lever } };

// Rows with the housing and places of another one
const r_nv14 = {
    ...r_el18,
    source: 'Front and the four rear levers from the labelled front and back figures of the NV14 manual, shape of the shoulder from photos from above and from the side (oscarliang.com). SE to SH sit under the two rear blocks and point towards the grips; their depth is an estimate. The two trims are mini joysticks. VRA = P1 and VRB = P2 after EdgeTX targets/pl18/hal.h.',
};
const r_t15h7 = {
    ...r_t15,
    source: 'Housing and places of the Jumper T15: EdgeTX describes this target as a radio identical to the T15 with another processor (pull request 7851), no photo of it was found. The controls themselves are those of the T15 by EdgeTX v2.12.6 (util/hw_defs/switch_config.py:453-467, targets/t15h7/hal.h), so they count as verified; only the places are taken from the T15. T15 read by eye from the maker\'s product photo and overview figure (jumper-rc.com), names as printed there.',
};
const r_x20proaw = {
    ...r_x20pro,
    source: 'The drawing of the X20 Pro (x20pro.js): the Pro AW has the same places with other caps and side sliders. SG is a latching 2-position switch, as the Ethos 26.2.1 simulator of the X20PROAW target configures it. Front read by eye from the maker\'s straight product photo of the X20 Pro (frsky-rc.com); names as printed on the radio and in the labelled figures of the X20 Pro manual, SI, SJ, SK and SL from its back figure (SWI, SWJ, SK, SL), mirrored to the pilot\'s view. Shoulder from the perspective figure of the manual and the X20 of the same case family, depth of SE to SH about a tenth uncertain. Assumed: the numbering of SW1 to SW6. Screen tower shortened by half a unit, shoulder depth enlarged for the symbols.',
};
const r_x9lites = {
    ...r_x9lite,
    source: 'Front read by eye from the labelled figure of the maker\'s X9 Lite / X9 Lite S manual, checked against the maker\'s front photo of the S (frsky-rc.com); names from the same figure. Shoulder: SD and SE as on the X9 Lite, the push buttons SF and SG behind them from the rear figure of the manual and the maker\'s photo of the right side, the left side mirrored. Antenna shortened on the shoulder, shoulder depth enlarged for the symbols.',
    controls: {
        ...r_x9lite.controls,
        SF: { face: 'top', x: 8.1, y: 19.1, basis: 'manual' },
        SG: { face: 'top', x: 91.9, y: 19.1, basis: 'photo' },
    },
};
// Function buttons where the T-Pro S has bars, the first three details of its front
const r_tprov2 = {
    ...r_tpros,
    source: 'Front from the maker\'s photo (jumper-rc.com) on the housing of the T-Pro S, which it shares; the order on the shoulder from the maker\'s rear photo, the exact places from the T-Pro S. The antenna covers the wheels and part of the latching bars: their depth is estimated after the T-Pro. Which EdgeTX letter belongs to the left and which to the right is assumed (nothing printed on the radio, no letters in the manual), also the count of the six buttons.',
    front: { ...r_tpros.front, details: r_tpros.front.details.slice(3) },
    controls: {
        ...r_tpros.controls,
        SW1: { face: 'front', x: 34, y: 6.6, verified: false, basis: 'photo' },
        SW2: { face: 'front', x: 40.4, y: 6.6, basis: 'photo' },
        SW3: { face: 'front', x: 46.8, y: 6.6, basis: 'photo' },
        SW4: { face: 'front', x: 53.2, y: 6.6, basis: 'photo' },
        SW5: { face: 'front', x: 59.6, y: 6.6, basis: 'photo' },
        SW6: { face: 'front', x: 66, y: 6.6, basis: 'photo' },
    },
};

export const RADIO_DRAWINGS = deepFreeze({
    n14: r_n14,
    f16: r_f16,
    el18: r_el18,
    nv14: r_nv14,
    pa01: r_pa01,
    pl18: r_pl18,
    pl18ev: r_pl18ev,
    pl18u: r_pl18u,
    st16: r_st16,
    horus: r_horus,
    x12s: r_x12s,
    xlites: r_xlites,
    x7: r_x7,
    x9lite: r_x9lite,
    x9lites: r_x9lites,
    x9d: r_x9d,
    'x9d+2019': r_x9d_2019,
    x9e: r_x9e,
    v12: r_v12,
    v14: r_v14,
    v15: r_v15,
    v16: r_v16,
    c14: r_c14,
    bumblebee: r_bumblebee,
    tpro: r_tpro,
    tpros: r_tpros,
    tprov2: r_tprov2,
    t12: r_t12,
    t12max: r_t12max,
    t14: r_t14,
    t15: r_t15,
    t15pro: r_t15pro,
    t15h7: r_t15h7,
    t16: r_t16,
    t18h7: r_t18h7,
    t20: r_t20,
    t22: r_t22,
    boxer: r_boxer,
    gx12: r_gx12,
    gx15: r_gx15,
    pocket: r_pocket,
    tx12: r_tx12,
    tx15: r_tx15,
    'tx15-3pos': r_tx15_3pos,
    tx16s: r_tx16s,
    tx16smk3: r_tx16smk3,
    zorro: r_zorro,
    // the Ethos rows (radios.js ETHOS_RADIOS)
    x18: r_x18,
    x20pro: r_x20pro,
    x20proaw: r_x20proaw,
    x20: r_x20,
    x20r: r_x20r,
    xe: r_xe,
    twxlite: r_twxlite,
    x14: r_x14,
    kavan_v15: r_kavan_v15,
    kavan_v20: r_kavan_v20,
});

// Drawing of a row of the dropdown, null for an unknown row or one that is not drawn yet.
export function radioDrawing(id) {
    return (Object.hasOwn(RADIO_DRAWINGS, id) && RADIO_DRAWINGS[id]) || null;
}
