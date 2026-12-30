'use strict';

// SVG markup of the transmitter avatar (model from js/radioAvatar.js), one drawing per face.
// Pure: returns a string, no DOM. Sizes are user units of the viewBox, so the drawing scales with
// its container; colours come from classes in src/css/tabs/auxiliary.css. The tab finds the live
// parts by data-sw / data-pos and only moves classes and the live text:
//   .radio-avatar-callout[data-sw]         callout of a control
//   .radio-avatar-switch[data-sw]          symbol of a switch
//   .radio-avatar-row[data-sw][data-pos]   callout row of a position (.locked = fixed core),
//                                          of a proportional knob without data-pos
//   .radio-avatar-dot[data-sw][data-pos]   position marker on the switch
//   .radio-avatar-btn[data-sw][data-pos]   button of a multi-button switch (GX12 GR1)
//   .radio-avatar-analog[data-sw]          assignable knob or slider (.used)
//   .radio-avatar-live[data-sw]            live text in the callout header
//   tspan[data-mode]                       one mode of a row
//   .radio-avatar-hit[data-sw]             invisible click target under a knob or slider and its name
// Symbol, name and callout of a control with .editable open its dialog; by keyboard each control is one
// stop, the callout, or the symbol of a knob without one.
// The housing is drawn from data (js/radioSetup/drawings), in units of 1 % of its width.

import { ACRO, modeById } from './radioSetup/index.js';
import { placeSymbols, placeCallouts, spreadButtons, firstFree, PLACE_R } from './radioAvatarLayout.js';

export const AVATAR_W = 1300;
const BX = 300;          // left edge of the housing
export const UNIT = 7;   // canvas units per drawing unit: housing 700 wide
const CW = 230;
const HH = 24;
const RH = 20;
const GAP = 10;
const MARGIN = 10;
const NOTE_H = 26;

// Roles of the shapes of a drawing; each has one look (class radio-avatar-shape-<role>).
//   part    antenna, carrying handle, switch lever, strap: in front of or behind the housing
//   panel   raised or framed area of the housing   edge    line only, not filled
//   grip    rubber grip                            screen  display
//   key     push button, wheel, power key (nothing the wizard assigns)
export const SHAPE_ROLES = Object.freeze(['part', 'panel', 'edge', 'grip', 'screen', 'key']);

// Shoulder view: seen from the pilot's side and above, camera TILT_DEG over the horizontal. The
// shoulder (face 'top', y 0 = front edge at the stick face) is foreshortened in depth by
// sin(TILT_DEG), the upper part of the stick face (face 'front', y 0 = top edge) below it by
// cos(TILT_DEG). x is the same on both faces, so a shoulder switch stands right above the front
// switch under it.
export const TILT_DEG = 75;
const TILT_SIN = Math.sin((TILT_DEG * Math.PI) / 180);
const TILT_COS = Math.cos((TILT_DEG * Math.PI) / 180);
// Front elements down to this part of the front's height are shown below the shoulder as marks.
const GHOST_MAX_Y = 0.35;
const GHOST_R = 12;
// The strip of the front face reaches this far below the gimbals.
const STRIP_MARGIN = 3;
// Sticks: cap relative to the gimbal, length out of the front face towards the pilot (drawing only).
const STICK_CAP = 0.2;
const STICK_LEN = 4;

// Switch symbols. The position dots (r 7.2, 6-position ring 9) belong to the click target. A toggle switch or
// button holds its name and, right of it, the column of dots in the direction the lever travels, position 0 at
// the top. A 6-position element has its dots on a ring around its body.
// Symbols stand on the true place of the switch; where neighbours are too close they are moved
// (js/radioAvatarLayout.js), and a symbol that no longer covers its place is linked to a mark there.
export const SWITCH_R = 34;
export const BUTTON_HALF = 32;
export const SIX_BODY_R = 24;
export const BLOCK_HALF = 20;    // button of a multi-button element
const BLOCK_PITCH = 2 * BLOCK_HALF + 4;
export const DOT_R = 7.2;
const DOT_STEP = 15.4;           // centre distance in the column: 2 * DOT_R + 1 gap
const DOT_X = 15;                // column centre right of the switch centre
const NAME_X = -11;              // name centre left of it
const NAME_SIZE = 16;
export const SIX_DOT_R = 9;
const SIX_RING = SIX_BODY_R + SIX_DOT_R;
const UNVERIFIED_GAP = 4;
const HIT_HALF = 22;             // click target of a knob or slider, at least
const HIT_LABEL = 5;             // and around its name

export function escapeSvg(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const n = (v) => Math.round(v * 10) / 10;

export function positionSymbols(element) {
    if (element.type === '3pos') return ['↑', '–', '↓'];
    if (element.type === '2pos') return ['↑', '↓'];
    if (element.type === 'momentary') return ['○', '●'];
    if (element.type === 'buttons') return element.positions.map((p) => p.label);
    return element.positions.map((_, p) => String(p + 1));
}

// names(id): what the tab calls the mode (texts.modeName), default its name in the firmware.
export function modeLabel(mode, names) {
    if (mode === ACRO) return ACRO;
    const found = modeById(mode);
    return (names && names(mode)) || (found ? found.name : `box #${mode}`);
}

// ---- shapes of the drawing -----------------------------------------------------------------------

// Path data (absolute M L H V Q C Z) as [command, ...numbers].
function parsePath(d) {
    const out = [];
    (d.match(/[MLHVQCZ]|-?\d*\.?\d+/g) || []).forEach((t) => {
        if (/[A-Z]/.test(t)) out.push([t]);
        else out[out.length - 1].push(Number(t));
    });
    return out;
}

// A turned rect (rot: degrees clockwise on the front face, around its middle) as path data.
function turnedRect([x, y, w, h, r = 0], rot) {
    const a = (rot * Math.PI) / 180;
    const p = (px, py) => {
        const dx = px - x - w / 2;
        const dy = py - y - h / 2;
        return `${(x + w / 2 + dx * Math.cos(a) - dy * Math.sin(a)).toFixed(3)},${(y + h / 2 + dx * Math.sin(a) + dy * Math.cos(a)).toFixed(3)}`;
    };
    return `M${p(x + r, y)} L${p(x + w - r, y)} Q${p(x + w, y)} ${p(x + w, y + r)} L${p(x + w, y + h - r)} Q${p(x + w, y + h)} ${p(x + w - r, y + h)}`
        + ` L${p(x + r, y + h)} Q${p(x, y + h)} ${p(x, y + h - r)} L${p(x, y + r)} Q${p(x, y)} ${p(x + r, y)} Z`;
}

const plainShape = (s) => (s.rect && s.rot ? { ...s, rect: undefined, d: turnedRect(s.rect, s.rot) } : s);

// Extent of a shape in drawing units, control points of curves included.
function shapeExtent(shape) {
    const s = plainShape(shape);
    const xs = [];
    const ys = [];
    if (s.rect) {
        xs.push(s.rect[0], s.rect[0] + s.rect[2]);
        ys.push(s.rect[1], s.rect[1] + s.rect[3]);
    } else if (s.circle) {
        xs.push(s.circle[0] - s.circle[2], s.circle[0] + s.circle[2]);
        ys.push(s.circle[1] - s.circle[2], s.circle[1] + s.circle[2]);
    } else if (s.line) {
        xs.push(s.line[0], s.line[2]);
        ys.push(s.line[1], s.line[3]);
    } else {
        parsePath(s.d).forEach(([cmd, ...v]) => {
            if (cmd === 'H') xs.push(...v);
            else if (cmd === 'V') ys.push(...v);
            else v.forEach((value, i) => (i % 2 ? ys : xs).push(value));
        });
    }
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

// Lines of a shape as canvas segments (curves by their control points), to keep names off them.
function shapeSegments(shape, map) {
    const s = plainShape(shape);
    let runs;
    if (s.rect) {
        const [x, y, w, h] = s.rect;
        runs = [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]];
    } else if (s.circle) {
        const [x, y, r] = s.circle;
        runs = [Array.from({ length: 13 }, (_, k) => [x + r * Math.cos((k * Math.PI) / 6), y + r * Math.sin((k * Math.PI) / 6)])];
    } else if (s.line) {
        runs = [[s.line.slice(0, 2), s.line.slice(2)]];
    } else {
        runs = [];
        parsePath(s.d).forEach(([cmd, ...v]) => {
            const run = runs[runs.length - 1];
            const last = run && run[run.length - 1];
            if (cmd === 'M') runs.push([v.slice(0, 2)]);
            else if (cmd === 'H') run.push([v[0], last[1]]);
            else if (cmd === 'V') run.push([last[0], v[0]]);
            else if (cmd === 'Z') run.push(run[0]);
            else for (let i = 0; i < v.length; i += 2) run.push([v[i], v[i + 1]]);
        });
    }
    const on = (x) => runs.flatMap((run) => run.slice(1).map((q, i) => [[map.x(x(run[i][0])), map.y(run[i][1])], [map.x(x(q[0])), map.y(q[1])]]));
    return on((x) => x).concat(s.mirror ? on((x) => 100 - x) : []);
}

// map: { x(x), y(y), sy } from drawing to canvas units; sy < 0 turns the face upside down.
function shapeSvg(shape, map, cls) {
    const s = plainShape(shape);
    const one = (x) => {
        const sy = Math.abs(map.sy);
        if (s.rect) {
            const [rx, ry, w, h, r = 0] = s.rect;
            const left = Math.min(x(rx), x(rx + w));
            const top = Math.min(map.y(ry), map.y(ry + h));
            return `<rect class="${cls}" x="${n(left)}" y="${n(top)}" width="${n(w * UNIT)}" height="${n(h * sy)}" rx="${n(r * UNIT)}" ry="${n(r * sy)}"/>`;
        }
        if (s.circle) {
            const [cx, cy, r] = s.circle;
            return `<ellipse class="${cls}" cx="${n(x(cx))}" cy="${n(map.y(cy))}" rx="${n(r * UNIT)}" ry="${n(r * sy)}"/>`;
        }
        if (s.line) {
            const [x1, y1, x2, y2] = s.line;
            return `<line class="${cls}" x1="${n(x(x1))}" y1="${n(map.y(y1))}" x2="${n(x(x2))}" y2="${n(map.y(y2))}"/>`;
        }
        const d = parsePath(s.d).map(([cmd, ...v]) => {
            if (cmd === 'H') return `H${n(x(v[0]))}`;
            if (cmd === 'V') return `V${n(map.y(v[0]))}`;
            return cmd + v.map((value, i) => n(i % 2 ? map.y(value) : x(value))).join(',');
        }).join(' ');
        return `<path class="${cls}" d="${d}"/>`;
    };
    return one(map.x) + (s.mirror ? one((x) => map.x(100 - x)) : '');
}

const shapesSvg = (shapes, map) => shapes.map((s) => shapeSvg(s, map, `radio-avatar-shape radio-avatar-shape-${s.role}`)).join('');

// ---- geometry ------------------------------------------------------------------------------------

// Projection of the tilted shoulder view. project(face, x, y) -> { x, y } in canvas units:
//   top:   y_c = edgeY - y * UNIT * sin(tilt)
//   front: y_c = edgeY + y * UNIT * cos(tilt)
// edgeY is the front edge where both faces meet; the rear of the shoulder is at the top.
export function tiltProjection(model) {
    const { front, top } = model.drawing;
    const rear = Math.max(top.depth, ...[{ d: top.body }, ...top.behind, ...top.details].map((s) => shapeExtent(s).y1));
    const topScale = UNIT * TILT_SIN;
    const frontScale = UNIT * TILT_COS;
    // Elements on the rear edge reach beyond it.
    const reach = model.elements.filter((e) => e.place && e.place.face === 'top').map((e) => {
        if (e.kind === 'switch') return e.place.y * topScale + SWITCH_R + UNVERIFIED_GAP;
        const s = analogShape(e, (x) => x * UNIT, (y) => -y * topScale, topScale);
        return (s.r === undefined ? -s.y0 : s.r - s.y) + UNVERIFIED_GAP;
    });
    const edgeY = Math.max(2 * MARGIN + rear * topScale, ...reach.map((r) => MARGIN + r));
    const stripEnd = Math.min(front.height, Math.max(front.height * GHOST_MAX_Y, ...model.sticks.map((st) => st.y + st.r + STRIP_MARGIN)));
    return {
        topScale,
        frontScale,
        edgeY,
        stripEnd,
        stripBottom: edgeY + stripEnd * frontScale,
        project: (face, x, y) => ({ x: BX + x * UNIT, y: face === 'top' ? edgeY - y * topScale : edgeY + y * frontScale }),
        // A stick: gimbal circle on the front face (an ellipse, flattened by cos), the stick points
        // out of the face towards the pilot, which the camera sees as a shift down by
        // length * sin; the cap is a ball, so it stays round.
        stick(st) {
            const cy = edgeY + st.y * frontScale;
            const r = st.r * UNIT;
            return { cx: BX + st.x * UNIT, cy, rx: r, ry: r * TILT_COS, headY: cy + STICK_LEN * UNIT * TILT_SIN, headR: r * STICK_CAP };
        },
    };
}

// Front elements drawn as orientation marks in the tilted view (no callout, no live state).
export function tiltGhosts(model) {
    return model.elements.filter((e) => e.kind !== 'trim' && e.place && e.place.face === 'front' && !e.place.points
        && e.place.y <= model.drawing.front.height * GHOST_MAX_Y);
}

// Centres of the position dots: { x, y, r } per position, (px, py) = centre of the symbol.
export function dotCentres(e, px, py) {
    const count = e.positions.length;
    if (e.type === '6pos') {
        return e.positions.map((_, p) => {
            const a = ((-150 + p * (300 / (count - 1))) * Math.PI) / 180;
            return { x: px + SIX_RING * Math.cos(a), y: py + SIX_RING * Math.sin(a), r: SIX_DOT_R };
        });
    }
    // The dots lie in the direction the lever travels. Toggle switches and buttons
    // on both faces travel along the face's y axis (shoulder: front/rear, front face: up/down), so
    // the dots form a column right of the name, position 0 ("Up") at the top of the drawing.
    return e.positions.map((_, p) => ({ x: px + DOT_X, y: py + (p - (count - 1) / 2) * DOT_STEP, r: DOT_R }));
}

// Flat push buttons are squares, levers are circles; a latching button (form 'button') has the type
// of a 2-position switch.
const isSquare = (e) => e.type === 'momentary' || e.place.form === 'button';

const square = (name, x, y, half) => ({ name, x0: x - half, y0: y - half, x1: x + half, y1: y + half });

const boundsOf = (buttons) => {
    const xs = buttons.map((b) => b[0]);
    const ys = buttons.map((b) => b[1]);
    return { x0: Math.min(...xs) - BLOCK_HALF, x1: Math.max(...xs) + BLOCK_HALF, y0: Math.min(...ys) - BLOCK_HALF, y1: Math.max(...ys) + BLOCK_HALF };
};

// "Not verified" around a shape: dashed ring and, right above, the question mark.
function doubt(s) {
    if (s.r !== undefined) {
        const r = s.r + UNVERIFIED_GAP;
        return { ring: { x: s.x, y: s.y, r }, mark: [s.x + r, s.y - 0.75 * r] };
    }
    const g = UNVERIFIED_GAP;
    return { ring: { x0: s.x0 - g, x1: s.x1 + g, y0: s.y0 - g, y1: s.y1 + g }, mark: [s.x1 + g + 2, s.y0 + 8] };
}

// The shapes the "not verified" mark covers, the ring with everything inside.
function doubtShapes(name, s) {
    const { ring, mark } = doubt(s);
    return [{ ...ring, name }, { name: `${name} ?`, x0: mark[0], x1: mark[0] + 9, y0: mark[1] - 11, y1: mark[1] + 1 }];
}

function doubtSvg(s) {
    const { ring, mark } = doubt(s);
    const cls = 'class="radio-avatar-unverified-ring"';
    return (ring.r !== undefined
        ? `<circle ${cls} cx="${n(ring.x)}" cy="${n(ring.y)}" r="${n(ring.r)}"/>`
        : `<rect ${cls} x="${n(ring.x0)}" y="${n(ring.y0)}" width="${n(ring.x1 - ring.x0)}" height="${n(ring.y1 - ring.y0)}" rx="12"/>`)
        + `<text class="radio-avatar-unverified-mark" x="${n(mark[0])}" y="${n(mark[1])}" font-size="14">?</text>`;
}

// Symbol of a switch at its true place (canvas units): shapes it covers, how far it may move and
// still cover the place, and the centres of its buttons.
function symbolAt(e, X, Y) {
    const x = X(e.place.x);
    const y = Y(e.place.y);
    const out = { name: e.name, x, y };
    if (e.place.sym) out.fixed = { x: X(e.place.sym[0]), y: Y(e.place.sym[1]) };
    if (e.place.points) {
        out.buttons = spreadButtons(e.place.points.map((p) => [X(p[0]), Y(p[1])]), BLOCK_PITCH, BLOCK_HALF);
        out.shapes = out.buttons.map((p, i) => square(`${e.name}#${i + 1}`, p[0], p[1], BLOCK_HALF));
        out.reach = BLOCK_HALF;
    } else if (e.type === '6pos') {
        out.shapes = [{ name: e.name, x, y, r: SIX_RING + SIX_DOT_R }];
        out.reach = SIX_BODY_R;
    } else if (isSquare(e)) {
        out.shapes = [square(e.name, x, y, BUTTON_HALF)];
        out.reach = BUTTON_HALF - PLACE_R;
    } else {
        out.shapes = [{ name: e.name, x, y, r: SWITCH_R }];
        out.reach = SWITCH_R - PLACE_R;
    }
    if (e.unverified) out.shapes = doubtShapes(e.name, out.buttons ? boundsOf(out.buttons) : out.shapes[0]);
    return out;
}

// Knob, thumb wheel, slider or trim on its face (canvas units): half sizes before turning ({ w, h },
// or { r } for round ones) and the shape it covers.
function analogShape(e, X, Y, sy) {
    const x = X(e.place.x);
    const y = Y(e.place.y);
    const name = e.name || `trim ${n(x)} ${n(y)}`;
    const { orient, rot = 0, form, size } = e.place;
    const along = Math.abs(sy);
    let half;
    if (form === 'wheel') half = { w: (size[0] * UNIT) / 2, h: (size[1] * along) / 2 };
    else if (e.kind === 'slider' || (e.kind === 'trim' && orient !== 'pad')) {
        const v = orient === 'v';
        const len = ((e.place.len || (e.kind === 'trim' ? 5 : 10)) * (v ? along : UNIT)) / 2;
        const thick = e.kind === 'trim' ? 7 : 9;
        half = v ? { w: thick, h: len } : { w: len, h: thick };
    } else {
        const r = (e.place.r || 2.6) * UNIT;
        return { name, x, y, r, half: { r } };
    }
    const a = (rot * Math.PI) / 180;
    const w = Math.abs(half.w * Math.cos(a)) + Math.abs(half.h * Math.sin(a));
    const h = Math.abs(half.w * Math.sin(a)) + Math.abs(half.h * Math.cos(a));
    return { name, x0: x - w, x1: x + w, y0: y - h, y1: y + h, half };
}

// Boxes a name could take around a shape, best first: below, above, outwards, inwards, then farther.
// The name of a block of buttons stands in its middle if it can; at a corner it would read as the
// name of the button there.
const LABEL_SIZE = 11;
const SCREEN_FRAME = 5;           // widest frame of a screen, in drawing units
// Width of a name in em: 0.62 per character, a W is half as wide again.
const labelWidth = (text) => [...text].reduce((w, c) => w + (c === 'W' ? 0.95 : 0.62), 0);
function labelCandidates(text, s, outward, kind, sideFirst) {
    const w = labelWidth(text) * LABEL_SIZE;
    const b = s.r === undefined ? s : { x0: s.x - s.r, x1: s.x + s.r, y0: s.y - (s.ry || s.r), y1: s.y + (s.ry || s.r) };
    const cx = (b.x0 + b.x1) / 2;
    const cy = (b.y0 + b.y1) / 2;
    const at = (x, y) => ({ x0: x - w / 2, x1: x + w / 2, y0: y - 5.5, y1: y + 5.5, x, baseline: y + 4 });
    const middle = (d) => [at(cx, b.y1 + d + 5.5), at(cx, b.y0 - d - 5.5)];
    const out = kind === 'block' ? [3, 7, 12, 16].flatMap(middle) : [];
    [3, 7, 12].forEach((d) => {
        const vertical = middle(d);
        const sides = [outward, -outward].map((o) => at((o < 0 ? b.x0 : b.x1) + o * (d + w / 2), cy));
        out.push(...(sideFirst ? [...sides, ...vertical] : [...vertical, ...sides]));
        [outward, -outward].forEach((o) => [1, -1].forEach((v) => out.push(at((o < 0 ? b.x0 : b.x1) + o * (d - 2 + w / 2), (v > 0 ? b.y1 : b.y0) + v * 4))));
    });
    return out;
}

// Does the element sit at the end of this stick (on: 'stick')?
const onStick = (e, st) => e.place.on === 'stick' && Math.hypot(st.x - e.place.x, st.y - e.place.y) < st.r;

// Trim whose stick or pad is pressed to work this switch (on: 'trim'): the one at its place.
const TRIM_NEAR = 1.5;
function trimOf(e, here) {
    if (e.place.on !== 'trim') return null;
    return here.find((t) => t.kind === 'trim' && Math.hypot(t.place.x - e.place.x, t.place.y - e.place.y) <= TRIM_NEAR) || null;
}

// Switches always have a callout, knobs and sliders once they are assigned (js/radioAvatar.js).
const hasCallout = (e) => Boolean(e.positions);
// Rows of a callout: one per position, one more per line of a button chain (e.chain.lines)
const calloutRows = (e) => e.positions.length + (e.chain ? e.chain.lines.length : 0);

const layoutCache = new WeakMap();

// Everything that is placed on one face, in canvas units; nothing of it overlaps:
//   symbols  { name: { x, y, buttons, linked, placeX, placeY } }, ghosts [{ name, x, y, rx, ry }],
//   labels   [{ text, x, baseline, kind }] names of knobs, sliders, trims, button blocks and marks,
//   boxes    callouts { sw, side, x, y, w, h, path }; path = leader from the box to the symbol.
// Depends only on the drawing and the kinds of the elements, not on modes or live state, so it is
// computed once per transmitter and face.
export function avatarGeometry(model, face) {
    const key = face + JSON.stringify(model.elements.map((e) => [e.name, e.type, e.unverified, e.positions ? calloutRows(e) : 0, e.place]));
    let known = layoutCache.get(model.drawing);
    if (!known) layoutCache.set(model.drawing, known = new Map());
    if (!known.has(key)) known.set(key, computeGeometry(model, face));
    return known.get(key);
}

function computeGeometry(model, face) {
    const { front, top } = model.drawing;
    const tilt = face === 'top' ? tiltProjection(model) : null;
    const above = Math.max(0, ...[{ d: front.body }, ...front.behind, ...front.details].map((s) => -shapeExtent(s).y0));
    // A symbol put above the housing by the drawing (sym) needs its room too.
    const raised = model.elements.filter((e) => e.place && e.place.face === 'front' && e.place.sym).map((e) => SWITCH_R + UNVERIFIED_GAP - e.place.sym[1] * UNIT);
    const originY = Math.max(2 * MARGIN + above * UNIT, ...raised.map((r) => MARGIN + r));
    const map = tilt
        ? { x: (x) => BX + x * UNIT, y: (y) => tilt.edgeY - y * tilt.topScale, sy: -tilt.topScale }
        : { x: (x) => BX + x * UNIT, y: (y) => originY + y * UNIT, sy: UNIT };
    const strip = tilt ? { x: map.x, y: (y) => tilt.edgeY + y * tilt.frontScale, sy: tilt.frontScale } : null;
    const here = model.elements.filter((e) => e.place && e.place.face === face);
    const switches = here.filter((e) => e.kind === 'switch');

    // What stands where it is: sticks, knobs, sliders, trims, marks of the front face.
    const solid = [];
    model.sticks.forEach((st) => {
        const name = `stick-${st.side}`;
        if (!tilt) {
            solid.push({ name, x: map.x(st.x), y: map.y(st.y), r: st.r * UNIT });
            return;
        }
        const k = tilt.stick(st);
        // The flat gimbal as steps around its ellipse.
        [[1, 0.5], [0.87, 0.8], [0.6, 1]].forEach(([w, h]) => solid.push({ name, x0: k.cx - k.rx * w, x1: k.cx + k.rx * w, y0: k.cy - k.ry * h, y1: k.cy + k.ry * h }));
        solid.push({ name, x: k.cx, y: k.headY, r: k.headR });
    });
    const analogs = new Map();
    here.filter((e) => e.kind !== 'switch').forEach((e) => {
        const shape = analogShape(e, map.x, map.y, map.sy);
        analogs.set(e, shape);
        if (hasCallout(e)) shape.owner = e.name;
        if (e.unverified) solid.push(...doubtShapes(shape.name, shape).map((s) => (hasCallout(e) ? { ...s, owner: e.name } : s)));
        else solid.push(shape);
    });
    const ghosts = (tilt ? tiltGhosts(model) : []).map((e) => {
        const p = tilt.project('front', e.place.x, e.place.y);
        return { name: e.name, x: p.x, y: p.y, rx: GHOST_R, ry: GHOST_R * TILT_COS };
    });
    ghosts.forEach((g) => solid.push({ name: `front:${g.name}`, x0: g.x - g.rx, x1: g.x + g.rx, y0: g.y - g.ry, y1: g.y + g.ry }));

    const boxesOf = (f, m, role) => f.details.filter((s) => s.role === role).flatMap((s) => {
        const b = shapeExtent(s);
        const box = (x0, x1) => ({ x0: m.x(x0), x1: m.x(x1), y0: Math.min(m.y(b.y0), m.y(b.y1)), y1: Math.max(m.y(b.y0), m.y(b.y1)) });
        return s.mirror ? [box(b.x0, b.x1), box(100 - b.x1, 100 - b.x0)] : [box(b.x0, b.x1)];
    });
    const screens = boxesOf(tilt ? top : front, map, 'screen');
    const avoid = [...screens.map((b) => ({ ...b, cost: 120 })), ...boxesOf(tilt ? top : front, map, 'key').map((b) => ({ ...b, cost: 12 }))];
    const wanted = switches.map((e) => symbolAt(e, map.x, map.y));
    // A trim that is also pressed to work a switch lies under its symbol.
    switches.forEach((e, i) => {
        const trim = trimOf(e, here);
        if (!trim) return;
        wanted[i].over = analogs.get(trim);
        wanted[i].over.owner = e.name;
    });
    const columns = { left: MARGIN, right: AVATAR_W - MARGIN - CW };
    const moved = placeSymbols(wanted, {
        blocked: solid, avoid, mirrorX: map.x(50),
        bounds: { x0: columns.left + CW + 8, x1: columns.right - 8, y0: MARGIN },
        floor: tilt ? tilt.edgeY : map.y(front.height),
    });
    const symbols = {};
    const obstacles = solid.slice();
    switches.forEach((e, i) => {
        const w = wanted[i];
        const { dx, dy, linked } = moved[i];
        symbols[e.name] = {
            x: w.x + dx, y: w.y + dy, linked, placeX: w.x, placeY: w.y,
            buttons: w.buttons ? w.buttons.map((b) => [b[0] + dx, b[1] + dy]) : null,
        };
        w.shapes.forEach((s) => obstacles.push(s.r === undefined
            ? { ...s, x0: s.x0 + dx, x1: s.x1 + dx, y0: s.y0 + dy, y1: s.y1 + dy, owner: e.name }
            : { ...s, x: s.x + dx, y: s.y + dy, owner: e.name }));
        if (linked) {
            const steps = Math.ceil(Math.hypot(dx, dy) / 6);
            for (let k = 0; k <= steps; k++) obstacles.push({ name: `place:${e.name}`, x: w.x + (dx * k) / steps, y: w.y + (dy * k) / steps, r: k ? 1 : PLACE_R, owner: e.name });
        }
    });

    // Names that stand beside their element, never on a screen or its frame (a panel close around
    // it): there they read as its content.
    const framed = (panel) => screens.some((b) => [b.x0 - panel.x0, panel.x1 - b.x1, b.y0 - panel.y0, panel.y1 - b.y1].every((d) => d >= 0 && d <= SCREEN_FRAME * UNIT));
    const noNames = screens.concat(tilt ? boxesOf(front, strip, 'screen') : boxesOf(front, map, 'panel').filter(framed));
    const lines = (f, m) => [...f.behind, { d: f.body }, ...f.details].flatMap((s) => shapeSegments(s, m));
    const drawn = tilt ? lines(top, map).concat(lines({ ...front, behind: [] }, strip)) : lines(front, map);
    const labels = [];
    // on: the stick its element sits on, the name may stand on it too
    const label = (text, shape, kind, sideFirst, on = null) => {
        if (!text) return;
        const x = shape.r === undefined ? (shape.x0 + shape.x1) / 2 : shape.x;
        const candidates = labelCandidates(text, shape, x < map.x(50) ? -1 : 1, kind, sideFirst).filter((c) => c.y0 >= 2);
        const found = firstFree(candidates, obstacles.filter((s) => !on || s.name !== `stick-${on.side}`).concat(noNames), drawn);
        if (!found) return;
        labels.push({ text, x: found.x, baseline: found.baseline, kind });
        obstacles.push({ name: `label:${text}`, x0: found.x0, x1: found.x1, y0: found.y0, y1: found.y1, text: true });
    };
    ghosts.forEach((g) => label(g.name, { x0: g.x - g.rx, x1: g.x + g.rx, y0: g.y - g.ry, y1: g.y + g.ry }, 'ghost', false));
    analogs.forEach((shape, e) => {
        const stick = model.sticks.find((st) => onStick(e, st)) || null;
        label(e.name, e.unverified ? doubt(shape).ring : shape, 'analog', e.place.orient === 'v' || stick !== null, stick);
    });
    switches.forEach((e) => {
        const at = symbols[e.name].buttons;
        if (at) label(e.name, e.unverified ? doubt(boundsOf(at)).ring : boundsOf(at), 'block', false);
    });

    let bottom = tilt
        ? Math.max(tilt.stripBottom, ...model.sticks.map((st) => { const k = tilt.stick(st); return k.headY + k.headR; }))
        : map.y(Math.max(front.height, ...[{ d: front.body }, ...front.behind, ...front.details].map((s) => shapeExtent(s).y1)));
    obstacles.forEach((s) => { bottom = Math.max(bottom, s.r === undefined ? s.y1 : s.y + s.r); });
    const boxes = here.filter(hasCallout).map((e) => {
        const at = symbols[e.name] || { x: map.x(e.place.x), y: map.y(e.place.y) };
        // The leader of a button block ends at the button next to its callout.
        const end = at.buttons ? at.buttons.slice().sort((a, b) => (e.place.side === 'left' ? a[0] - b[0] : b[0] - a[0]))[0] : [at.x, at.y];
        return { sw: e.name, side: e.place.side, h: HH + calloutRows(e) * RH + 6, w: CW, ex: end[0], ey: end[1], x: 0, y: 0, path: null };
    });
    placeCallouts(boxes, { obstacles, columns, width: CW, gap: GAP, top: MARGIN, bottom });
    boxes.forEach((b) => { bottom = Math.max(bottom, b.y + b.h); });
    const note = face === 'front' && model.unplaced.length > 0;
    const height = Math.ceil(bottom + MARGIN + (note ? NOTE_H : 0));
    return { width: AVATAR_W, height, map, strip, tilt, symbols, ghosts, labels, boxes, noteY: note ? height - MARGIN : null };
}

// ---- markup --------------------------------------------------------------------------------------

function dots(e, px, py, texts) {
    return dotCentres(e, px, py).map((d, p) => {
        const cell = e.positions[p];
        return `<circle class="radio-avatar-dot${lockedClass(cell)}" data-sw="${escapeSvg(e.name)}" data-pos="${p}" cx="${n(d.x)}" cy="${n(d.y)}" r="${d.r}"><title>${escapeSvg(cellTitle(e, cell, texts))}</title></circle>`;
    }).join('');
}

const lockedClass = (cell) => (cell.locked ? ' locked' : '');
const editableClass = (e) => (e.editable ? ' editable' : '');
const button = (e, label) => (e.editable ? ` tabindex="0" role="button" aria-label="${escapeSvg(label)}"` : '');

// " (with SG)" behind ARM on a button pair; texts.withPair(name) as the tab says it
const pairNote = (cell, texts) => (cell.pair ? ` (${texts.withPair ? texts.withPair(cell.pair) : `with ${cell.pair}`})` : '');

function cellTitle(e, cell, texts) {
    const what = (cell.modes.length ? cell.modes.map((m) => modeLabel(m, texts.modeName)).join(' + ') : texts.free) + pairNote(cell, texts);
    return `${e.name} ${cell.label}: ${what}${cell.locked ? ` (${texts.locked})` : ''}`;
}

const text = (cls, x, y, size, content, anchor = 'middle') => `<text${cls ? ` class="${cls}"` : ''} x="${n(x)}" y="${n(y)}" text-anchor="${anchor}" font-size="${size}">${escapeSvg(content)}</text>`;

function switchGlyph(e, g, texts) {
    const name = escapeSvg(e.name);
    const at = g.symbols[e.name];
    const { x: px, y: py } = at;
    let s = `<g class="radio-avatar-el radio-avatar-switch ${e.used ? 'used' : 'free'}${e.unverified ? ' unverified' : ''}${editableClass(e)}" data-sw="${name}">`;
    if (at.buttons) {
        const symbols = positionSymbols(e);
        at.buttons.forEach(([x, y], p) => {
            const cell = e.positions[p];
            if (!cell) return;
            s += `<g class="radio-avatar-btn${lockedClass(cell)}" data-sw="${name}" data-pos="${p}">`;
            s += `<rect x="${n(x - BLOCK_HALF)}" y="${n(y - BLOCK_HALF)}" width="${2 * BLOCK_HALF}" height="${2 * BLOCK_HALF}" rx="6"/>`;
            s += `${text('', x, y + 6, NAME_SIZE, symbols[p])}</g>`;
        });
        const note = e.shownOnly && texts.shownOnlyNote ? `<title>${escapeSvg(texts.shownOnlyNote)}</title>` : '';
        return `${s}${e.unverified ? doubtSvg(boundsOf(at.buttons)) : ''}${note}</g>`;
    }
    const six = e.type === '6pos';
    s += isSquare(e)
        ? `<rect class="radio-avatar-body-sw" x="${n(px - BUTTON_HALF)}" y="${n(py - BUTTON_HALF)}" width="${2 * BUTTON_HALF}" height="${2 * BUTTON_HALF}" rx="12"/>`
        : `<circle class="radio-avatar-body-sw" cx="${n(px)}" cy="${n(py)}" r="${six ? SIX_BODY_R : SWITCH_R}"/>`;
    const size = e.name.length > 2 ? 12 : NAME_SIZE;
    s += text('radio-avatar-name', six ? px : px + NAME_X, py + 0.36 * size, size, e.name);
    s += dots(e, px, py, texts);
    if (e.unverified) {
        s += doubtSvg(isSquare(e) ? square('', px, py, BUTTON_HALF) : { x: px, y: py, r: six ? SIX_RING + SIX_DOT_R : SWITCH_R });
        if (e.verifyNote) s += `<title>${escapeSvg(e.verifyNote)}</title>`;
    }
    return `${s}</g>`;
}

// Link from a symbol that stands beside its switch to the true place.
function placeMark(e, g) {
    const at = g.symbols[e.name];
    if (!at.linked) return '';
    const end = at.buttons
        ? at.buttons.slice().sort((a, b) => Math.hypot(a[0] - at.placeX, a[1] - at.placeY) - Math.hypot(b[0] - at.placeX, b[1] - at.placeY))[0]
        : [at.x, at.y];
    return `<g class="radio-avatar-place ${e.used ? 'used' : 'free'}" data-el="${escapeSvg(e.name)}">`
        + `<line x1="${n(at.placeX)}" y1="${n(at.placeY)}" x2="${n(end[0])}" y2="${n(end[1])}"/>`
        + `<circle cx="${n(at.placeX)}" cy="${n(at.placeY)}" r="${PLACE_R}"/></g>`;
}

// What a switch, knob or slider does, in one line.
function controlTitle(e, texts) {
    if (!e.positions) return texts.free;
    if (e.proportional) return texts.proportional(e);
    const cells = e.positions.map((cell) => `${cell.label} ${cell.modes.map((m) => modeLabel(m, texts.modeName)).join(' + ') || texts.free}${pairNote(cell, texts)}`);
    return cells.concat(chainTexts(e, texts)).join(', ');
}

function analogGlyph(e, g, under, texts) {
    const px = g.map.x(e.place.x);
    const py = g.map.y(e.place.y);
    const shape = analogShape(e, g.map.x, g.map.y, g.map.sy);
    const { half } = shape;
    const v = e.place.orient === 'v';
    const rect = (w, h, r, cls = '') => `<rect${cls} x="${n(px - w)}" y="${n(py - h)}" width="${n(2 * w)}" height="${n(2 * h)}" rx="${r}"/>`;
    const knob = ' class="radio-avatar-knob"';
    const turn = e.place.rot ? ` transform="rotate(${e.place.rot} ${n(px)} ${n(py)})"` : '';
    // An assignable knob is a click target; without a callout it is also the stop of the keyboard.
    const state = e.editable ? ` editable${e.used ? ' used' : ''}" data-sw="${escapeSvg(e.name)}` : '';
    const stop = hasCallout(e) ? '' : button(e, `${e.name}: ${e.editable ? controlTitle(e, texts) : ''}`);
    let s = `<g class="radio-avatar-el radio-avatar-analog${state}"${e.name ? ` data-el="${escapeSvg(e.name)}"` : ''}${under ? ` data-under="${escapeSvg(under)}"` : ''}${turn}${stop}>`;
    if (e.place.form === 'wheel') {
        // Thumb wheel or thumb lever: ribs across the direction of travel (the longer side).
        s += rect(half.w, half.h, 4);
        const long = half.w > half.h;
        const ribs = [-0.5, 0, 0.5].map((k) => (long
            ? `M${n(px + k * half.w)},${n(py - half.h)} V${n(py + half.h)}`
            : `M${n(px - half.w)},${n(py + k * half.h)} H${n(px + half.w)}`));
        s += `<path d="${ribs.join(' ')}"/>`;
    } else if (e.kind === 'slider') {
        s += v ? rect(5, half.h, 5) + rect(9, 5, 3, knob) : rect(half.w, 5, 5) + rect(5, 9, 3, knob);
    } else if (half.r === undefined) {
        // Trim: slot with its rocker in the middle.
        s += rect(half.w, half.h, 3) + (v ? rect(half.w, 6, 2) : rect(6, half.h, 2));
    } else if (e.kind === 'trim') {
        // Four-way trim pad.
        const a = half.r * 0.55;
        s += `<circle cx="${n(px)}" cy="${n(py)}" r="${n(half.r)}"/><path d="M${n(px - a)},${n(py)} H${n(px + a)} M${n(px)},${n(py - a)} V${n(py + a)}"/>`;
    } else {
        s += `<circle cx="${n(px)}" cy="${n(py)}" r="${n(half.r)}"/><circle cx="${n(px)}" cy="${n(py)}" r="${n(half.r * 0.72)}"/>`;
        s += `<line x1="${n(px + half.r * 0.16)}" y1="${n(py - half.r * 0.23)}" x2="${n(px + half.r * 0.41)}" y2="${n(py - half.r * 0.57)}"/>`;
    }
    if (e.editable) s += `<title>${escapeSvg(`${e.name}: ${controlTitle(e, texts)}`)}</title>`;
    if (e.unverified) s += `</g><g class="radio-avatar-el unverified" data-el="${escapeSvg(e.name)}">${doubtSvg(shape)}`;
    return `${s}</g>`;
}

// Knobs and sliders are narrow: a click beside one or on its name counts too. Drawn below everything
// else, so a neighbour keeps its own place.
function hitAreas(knobs, g) {
    const area = (e, x0, y0, x1, y1) => `<rect class="radio-avatar-hit editable" data-sw="${escapeSvg(e.name)}" x="${n(x0)}" y="${n(y0)}" width="${n(x1 - x0)}" height="${n(y1 - y0)}"/>`;
    const around = knobs.map((e) => {
        const s = analogShape(e, g.map.x, g.map.y, g.map.sy);
        const b = s.r === undefined ? s : { x0: s.x - s.r, x1: s.x + s.r, y0: s.y - s.r, y1: s.y + s.r };
        const x = g.map.x(e.place.x);
        const y = g.map.y(e.place.y);
        return area(e, Math.min(b.x0, x - HIT_HALF), Math.min(b.y0, y - HIT_HALF), Math.max(b.x1, x + HIT_HALF), Math.max(b.y1, y + HIT_HALF));
    });
    const names = knobs.flatMap((e) => g.labels.filter((l) => l.text === e.name).map((l) => {
        const half = (labelWidth(l.text) * LABEL_SIZE) / 2 + HIT_LABEL;
        return area(e, l.x - half, l.baseline - 9.5 - HIT_LABEL, l.x + half, l.baseline + 1.5 + HIT_LABEL);
    }));
    return around.concat(names).join('');
}

export function lockIcon(x, y) {
    return `<g class="radio-avatar-lock" transform="translate(${n(x)},${n(y)})"><rect x="1" y="6" width="10" height="7" rx="1.5"/><path d="M3,6 V4 a3,3 0 0 1 6,0 V6"/></g>`;
}

// The lines of a button chain as the tab says them: texts.chainLine(line), default the key with its seconds
function chainTexts(e, texts) {
    if (!e.chain) return [];
    return e.chain.lines.map((line) => (texts.chainLine ? texts.chainLine(line) : `${line.from}-${line.to === null ? '' : line.to} s ${line.key}`));
}

function callout(e, b, texts, displayOnly) {
    const name = escapeSvg(e.name);
    const symbols = positionSymbols(e);
    const channels = e.channels && e.channels.length ? e.channels : (e.channel ? [e.channel] : []);
    const head = channels.length ? `${e.name} → ${channels.map((c) => `CH${c}`).join(', ')}` : e.name;
    let s = `<g class="radio-avatar-callout ${e.used ? 'used' : 'free'}${e.unverified ? ' unverified' : ''}${editableClass(e)}" data-sw="${name}"${button(e, `${e.name}: ${controlTitle(e, texts)}`)}>`;
    s += `<rect class="radio-avatar-box" x="${n(b.x)}" y="${n(b.y)}" width="${CW}" height="${b.h}" rx="6"/>`;
    s += `<path class="radio-avatar-head" d="M${n(b.x)},${n(b.y + HH)} V${n(b.y + 6)} Q${n(b.x)},${n(b.y)} ${n(b.x + 6)},${n(b.y)} H${n(b.x + CW - 6)} Q${n(b.x + CW)},${n(b.y)} ${n(b.x + CW)},${n(b.y + 6)} V${n(b.y + HH)} Z"/>`;
    s += `<text class="radio-avatar-head-text" x="${n(b.x + 10)}" y="${n(b.y + 17)}" font-size="13">${escapeSvg(head)}</text>`;
    // A chain button without a channel works on the radio itself: its hint instead of "no channel"
    // Function buttons the wizard only draws (radioAvatar.js shownOnly): that instead of "no channel", the reason as title
    const idle = (e.shownOnly && texts.shownOnly !== undefined && texts.shownOnly)
        || (e.chain && texts.chainHint !== undefined ? texts.chainHint : texts.notMixed);
    s += `<text class="radio-avatar-live" data-sw="${name}" x="${n(b.x + CW - 10)}" y="${n(b.y + 17)}" text-anchor="end" font-size="11">${e.used || displayOnly ? '' : escapeSvg(idle)}</text>`;
    if (e.unverified && e.verifyNote) s += `<title>${escapeSvg(e.verifyNote)}</title>`;
    if (e.shownOnly && texts.shownOnlyNote) s += `<title>${escapeSvg(texts.shownOnlyNote)}</title>`;
    if (e.proportional) {
        // One row without a position: what the channel moves.
        const moves = escapeSvg(texts.proportional(e));
        return `${s}<g class="radio-avatar-row" data-sw="${name}"><title>${name}: ${moves}</title>`
            + `<rect class="radio-avatar-row-bg" x="${n(b.x + 3)}" y="${n(b.y + HH + 1)}" width="${CW - 6}" height="${RH - 2}" rx="4"/>`
            + `<text class="radio-avatar-mode" x="${n(b.x + 12)}" y="${n(b.y + HH + 15)}" font-size="13">${moves}</text></g></g>`;
    }
    e.positions.forEach((cell, p) => {
        const ry = b.y + HH + p * RH;
        s += `<g class="radio-avatar-row${lockedClass(cell)}" data-sw="${name}" data-pos="${p}">`;
        s += `<title>${escapeSvg(cellTitle(e, cell, texts))}</title>`;
        s += `<rect class="radio-avatar-row-bg" x="${n(b.x + 3)}" y="${n(ry + 1)}" width="${CW - 6}" height="${RH - 2}" rx="4"/>`;
        s += `<text class="radio-avatar-symbol" x="${n(b.x + 12)}" y="${n(ry + 15)}" font-size="14">${escapeSvg(symbols[p])}</text>`;
        if (cell.modes.length) {
            const spans = cell.modes.map((m) => `<tspan data-mode="${escapeSvg(String(m))}">${escapeSvg(modeLabel(m, texts.modeName))}</tspan>`).join(' + ');
            s += `<text class="radio-avatar-mode" x="${n(b.x + 34)}" y="${n(ry + 15)}" font-size="13">${spans}${escapeSvg(pairNote(cell, texts))}</text>`;
        } else {
            s += `<text class="radio-avatar-mode radio-avatar-mode-free" x="${n(b.x + 34)}" y="${n(ry + 15)}" font-size="13">${escapeSvg(texts.free)}</text>`;
        }
        if (cell.locked) s += lockIcon(b.x + CW - 22, ry + 3);
        s += '</g>';
    });
    // The chain of a button, one row per hold time, in the rows' own classes
    chainTexts(e, texts).forEach((line, k) => {
        const ry = b.y + HH + (e.positions.length + k) * RH;
        s += `<g class="radio-avatar-row" data-sw="${name}"><title>${escapeSvg(`${e.name}: ${line}`)}</title>`;
        s += `<rect class="radio-avatar-row-bg" x="${n(b.x + 3)}" y="${n(ry + 1)}" width="${CW - 6}" height="${RH - 2}" rx="4"/>`;
        s += `<text class="radio-avatar-mode" x="${n(b.x + 12)}" y="${n(ry + 15)}" font-size="13">${escapeSvg(line)}</text></g>`;
    });
    return `${s}</g>`;
}

// Gimbal seen from the front: ring, window, slot, stick cap. under: names of the elements at the end of the stick.
function frontStick(st, g, under) {
    const x = g.map.x(st.x);
    const y = g.map.y(st.y);
    const r = st.r * UNIT;
    const rect = (w, h) => `<rect x="${n(x - w * r)}" y="${n(y - h * r)}" width="${n(2 * w * r)}" height="${n(2 * h * r)}" rx="${n(0.08 * r)}"/>`;
    return `<g class="radio-avatar-stick"${under.length ? ` data-under="${escapeSvg(under.join(' '))}"` : ''}><circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}"/><circle cx="${n(x)}" cy="${n(y)}" r="${n(0.86 * r)}"/>`
        + `${rect(0.62, 0.46)}${rect(0.42, 0.2)}<circle class="radio-avatar-stick-cap" cx="${n(x)}" cy="${n(y)}" r="${n(STICK_CAP * r)}"/></g>`;
}

const housing = (face, map, cls) => shapesSvg(face.behind, map) + shapeSvg({ d: face.body }, map, cls) + shapesSvg(face.details, map);

// Shoulder, the visible strip of the stick face below the front edge (the same drawing as the front
// view, flattened), a dashed line where the strip ends, and the upper front elements as flat
// orientation marks (no data-sw: no callout, click or live state; those belong to the front view).
function tiltBody(model, g) {
    const t = g.tilt;
    const { front, top } = model.drawing;
    let s = housing(top, g.map, 'radio-avatar-outline');
    const id = `radio-avatar-strip-${String(model.radio || model.transmitter).replace(/\W/g, '_')}`;
    // A screen unit that stands above the housing hides the shoulder behind it.
    const stripTop = Math.min(t.edgeY, ...front.details.map((d) => g.strip.y(shapeExtent(d).y0))) - 4;
    s += `<clipPath id="${id}"><rect x="${BX - 100}" y="${n(stripTop)}" width="900" height="${n(t.stripBottom - stripTop)}"/></clipPath>`;
    s += `<g clip-path="url(#${id})">${housing({ ...front, behind: [] }, g.strip, 'radio-avatar-outline radio-avatar-outline-front')}</g>`;
    s += `<line class="radio-avatar-cut" x1="${BX}" y1="${n(t.stripBottom)}" x2="${BX + 100 * UNIT}" y2="${n(t.stripBottom)}"/>`;
    g.ghosts.forEach(({ name, x, y, rx, ry }) => {
        const e = model.elements.find((element) => element.name === name);
        const state = e.used ? 'used' : (e.kind === 'switch' ? 'free' : 'analog');
        s += `<g class="radio-avatar-ghost ${state}" data-el="${escapeSvg(name)}"><ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(rx)}" ry="${n(ry)}"/></g>`;
    });
    // Sticks: gimbal ellipse, shaft towards the pilot, round cap. Orientation only.
    model.sticks.forEach((st) => {
        const k = t.stick(st);
        s += `<g class="radio-avatar-stick radio-avatar-stick-tilt" data-el="stick-${st.side}">`;
        s += `<ellipse cx="${n(k.cx)}" cy="${n(k.cy)}" rx="${n(k.rx)}" ry="${n(k.ry)}"/>`;
        s += `<line class="radio-avatar-stick-shaft" x1="${n(k.cx)}" y1="${n(k.cy)}" x2="${n(k.cx)}" y2="${n(k.headY)}"/>`;
        s += `<circle class="radio-avatar-stick-cap" cx="${n(k.cx)}" cy="${n(k.headY)}" r="${n(k.headR)}"/></g>`;
    });
    return s;
}

// texts: { title, free, locked, notMixed, unverified } as plain text (escaped here), unplaced(list)
// returns the plain note for the elements whose place is unknown, proportional(element) what the
// channel of a proportional knob moves, modeName(id) (optional) what the tab calls a mode.
export function renderAvatarSvg(model, face, texts) {
    const g = avatarGeometry(model, face);
    const here = model.elements.filter((e) => e.place && e.place.face === face);
    const switches = here.filter((e) => e.kind === 'switch');
    const byName = new Map(here.filter(hasCallout).map((e) => [e.name, e]));
    let s = `<svg xmlns="http://www.w3.org/2000/svg" class="radio-avatar-svg" data-face="${face}" data-transmitter="${escapeSvg(model.radio || model.transmitter)}" viewBox="0 0 ${g.width} ${g.height}" role="${model.displayOnly ? 'img' : 'group'}" aria-label="${escapeSvg(`${model.name}: ${texts.title}`)}">`;
    if (face === 'front') {
        s += housing(model.drawing.front, g.map, 'radio-avatar-outline');
        model.sticks.forEach((st) => { s += frontStick(st, g, here.filter((e) => onStick(e, st)).map((e) => e.name)); });
    } else {
        s += tiltBody(model, g);
    }
    const analogs = here.filter((e) => e.kind !== 'switch');
    s += hitAreas(analogs.filter((e) => e.editable), g);
    const glyph = (e) => {
        const pressed = e.kind === 'trim' && switches.find((sw) => trimOf(sw, here) === e);
        s += analogGlyph(e, g, pressed ? pressed.name : '', texts);
    };
    analogs.filter((e) => !hasCallout(e)).forEach(glyph);
    g.boxes.forEach((b) => {
        s += `<polyline class="radio-avatar-leader ${byName.get(b.sw).used ? 'used' : 'free'}" data-el="${escapeSvg(b.sw)}" points="${b.path.map((p) => `${n(p[0])},${n(p[1])}`).join(' ')}"/>`;
    });
    analogs.filter(hasCallout).forEach(glyph);   // like the switches on top of their leader
    switches.forEach((e) => { s += placeMark(e, g); });
    switches.forEach((e) => { s += switchGlyph(e, g, texts); });
    g.labels.forEach((l) => {
        const label = text(`radio-avatar-label radio-avatar-label-${l.kind}`, l.x, l.baseline, LABEL_SIZE, l.text);
        const named = here.find((e) => e.editable && e.name === l.text);
        s += named ? `<g class="editable" data-sw="${escapeSvg(named.name)}">${label}</g>` : label;
    });
    g.boxes.forEach((b) => { s += callout(byName.get(b.sw), b, texts, model.displayOnly); });
    if (g.noteY !== null) {
        s += `<text class="radio-avatar-note" x="${BX}" y="${g.noteY}" font-size="12">${escapeSvg(texts.unplaced(model.unplaced.join(', ')))}</text>`;
    }
    return `${s}</svg>`;
}
