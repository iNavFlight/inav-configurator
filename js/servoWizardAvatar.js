'use strict';

/*
 * Aircraft avatar for the servo wizard: a top view drawn from the generator's
 * surface list, in the style of resources/motor_order/airplane.svg (grey
 * airframe, left aileron red, right aileron green, elevator orange, rudder
 * blue, flight direction arrow). Every control surface is a clickable group
 * with data-surface="<id>".
 *
 * Pure module: returns an SVG string, no DOM access. Labels (servo numbers,
 * names) are passed in by the caller.
 */

const VIEW = { W: 400, H: 320 };
const BODY = '#999999';
const COLORS = {
    aileronL: '#ff0000',
    aileronR: '#00e000',
    flapL: '#ff8080',
    flapR: '#80f080',
    spoiler: '#ffd200',
    elevator: '#ff7f00',
    vtailL: '#ff7f00',
    vtailR: '#ffb060',
    rudder: '#00a6ff',
    option: '#b070ff',
    gimbal: '#00c0c0',
    free: '#c0c0c0',
};

const WING = { ROOT_X: 14, HALF_SPAN: 176, LE_Y: 100, TE_Y: 140, CS_DEPTH: 14 };
const TAIL = { Y: 262, HALF_SPAN: 58, DEPTH: 24, CS_DEPTH: 9 };

function escapeXml(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Elevons as the ailerons; a surface without a side as the right one; roles without a colour as options
function colorOf(s) {
    const role = s.role === 'elevon' ? 'aileron' : s.role;
    return COLORS[role + (s.side || 'R')] || COLORS[role] || COLORS.option;
}

// x on the half wing for a span fraction, side 'L' grows to the left
function spanX(side, f) {
    const cx = VIEW.W / 2;
    const d = WING.ROOT_X + f * WING.HALF_SPAN;
    return side === 'L' ? cx - d : cx + d;
}

// Shape of each surface as { x, y, w, h } (rectangles keep it simple and clickable)
function shapeOf(s, index) {
    const cx = VIEW.W / 2;
    const a = s.avatar || {};
    if (a.zone === 'wing') {
        const x1 = spanX(s.side, a.span[0]), x2 = spanX(s.side, a.span[1]);
        return { x: Math.min(x1, x2) + 1, y: WING.TE_Y - WING.CS_DEPTH, w: Math.abs(x2 - x1) - 2, h: WING.CS_DEPTH };
    }
    if (a.zone === 'wingTop') {
        const x1 = spanX(s.side, a.span[0]), x2 = spanX(s.side, a.span[1]);
        return { x: Math.min(x1, x2), y: WING.LE_Y + 12, w: Math.abs(x2 - x1), h: 6 };
    }
    if (s.role === 'elevator') {
        return { x: cx - TAIL.HALF_SPAN, y: TAIL.Y + TAIL.DEPTH - TAIL.CS_DEPTH, w: 2 * TAIL.HALF_SPAN, h: TAIL.CS_DEPTH };
    }
    if (s.role === 'vtail') {
        const x = s.side === 'L' ? cx - TAIL.HALF_SPAN : cx + 6;
        return { x, y: TAIL.Y + TAIL.DEPTH - TAIL.CS_DEPTH, w: TAIL.HALF_SPAN - 6, h: TAIL.CS_DEPTH };
    }
    if (s.role === 'rudder') {
        return { x: cx - 4, y: TAIL.Y + TAIL.DEPTH - 2, w: 8, h: 22 };
    }
    if (a.zone === 'fuselageTop' && s.role === 'spoiler') {
        return { x: cx - 30, y: WING.LE_Y + 12, w: 60, h: 6 };
    }
    if (a.zone === 'fuselageTop') {   // motor mast / EDF
        return { x: cx - 10, y: 160, w: 20, h: 26 };
    }
    if (a.zone === 'fuselageBottom') { // gear
        return { x: cx - 9, y: 196, w: 18, h: 18 };
    }
    if (a.zone === 'cockpit') {
        const order = { tilt: 0, pan: 1, roll: 2 }[s.kind] ?? 0;
        return { x: 300 + order * 30, y: 20, w: 26, h: 20 };
    }
    // free channels: a row of buttons at the bottom left
    const i = a.index ?? index;
    return { x: 6 + (i % 4) * 46, y: VIEW.H - 26 - Math.floor(i / 4) * 24, w: 42, h: 20 };
}

const GIMBAL_SHORT = { tilt: 'T', pan: 'P', roll: 'R' };
const STATE_CLASSES = { selected: 'is-selected', assigned: 'is-assigned', pending: 'is-pending', error: 'is-error', deflection: 'is-moving' };

function arrowFor(s, deflection) {
    if (!deflection) return '';
    if (s.kind === 'flap' || s.kind === 'tilt') return deflection > 0 ? '▲' : '▼';
    if (s.kind === 'side' || s.kind === 'pan' || s.kind === 'roll') return deflection > 0 ? '▶' : '◀';
    if (s.kind === 'ext') return deflection > 0 ? '⬇' : '⬆';
    return deflection > 0 ? '+' : '−';
}

// Text on a surface: its label, else the axis of a gimbal or the name of a free channel
function textOf(s, st) {
    if (st.label) return st.label;
    if (s.role === 'gimbal') return GIMBAL_SHORT[s.kind];
    return s.role === 'free' ? s.name : '';
}

// Where the arrow of a surface with shape r goes: behind the trailing edge for wing and tail,
// right of the fin, else above
function arrowAt(s, r) {
    const zone = s.avatar?.zone;
    if (zone === 'fin') return [r.x + r.w + 10, r.y + r.h / 2 + 4];
    return [r.x + r.w / 2, zone === 'wing' || zone === 'tail' ? r.y + r.h + 13 : r.y - 3];
}

const rectSvg = (r, fill) => `<rect x="${r.x.toFixed(1)}" y="${r.y.toFixed(1)}" width="${Math.max(4, r.w).toFixed(1)}" height="${r.h.toFixed(1)}" rx="2" fill="${fill}"/>`;
const textSvg = (kind, [x, y], text) => (text
    ? `<text class="servo-wizard-surface-${kind}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle">${text}</text>`
    : '');

// One surface: a clickable group with its rectangle, text and motion arrow; st: its state
function surfaceSvg(s, st, index) {
    const r = shapeOf(s, index);
    const classes = Object.keys(STATE_CLASSES).filter((k) => st[k]).map((k) => STATE_CLASSES[k]);
    const out = [`<g class="${['servo-wizard-surface', ...classes].join(' ')}" data-surface="${escapeXml(s.id)}" tabindex="0" role="button">`];
    // one servo for both ailerons: the left one too, its arrow the other way (+1 = right up, left down)
    if (s.avatar?.both) {
        const l = shapeOf({ ...s, side: 'L' }, index);
        out.push(rectSvg(l, COLORS.aileronL), textSvg('arrow', arrowAt(s, l), arrowFor(s, -(st.deflection || 0))));
    }
    out.push(rectSvg(r, colorOf(s)),
        textSvg('label', [r.x + r.w / 2, r.y + r.h / 2 + 4], escapeXml(textOf(s, st) || '')),
        textSvg('arrow', arrowAt(s, r), arrowFor(s, st.deflection)),
        '</g>');
    return out.join('');
}

/*
 * surfaces: from generate()
 * opts.state: { [surfaceId]: { label?, selected?, assigned?, pending?, deflection?: +1|-1, error? } }
 * opts.title: accessible title
 * Returns the SVG markup.
 */
function renderAvatar(surfaces, opts = {}) {
    const state = opts.state || {};
    const cx = VIEW.W / 2;
    const tailY = TAIL.Y;
    const out = [];
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" class="servo-wizard-avatar" viewBox="0 0 ${VIEW.W} ${VIEW.H}" role="img">`);
    if (opts.title) out.push(`<title>${escapeXml(opts.title)}</title>`);

    // Airframe
    const wl = cx - WING.ROOT_X - WING.HALF_SPAN, wr = cx + WING.ROOT_X + WING.HALF_SPAN;
    out.push(`<g class="servo-wizard-airframe" fill="${BODY}">`);
    out.push(`<path d="M${cx - 12} 70 Q${cx} 4 ${cx + 12} 70 L${cx + 7} ${tailY + TAIL.DEPTH} L${cx - 7} ${tailY + TAIL.DEPTH} Z"/>`);
    out.push(`<path d="M${cx - WING.ROOT_X} ${WING.LE_Y} L${wl} ${WING.LE_Y + 8} L${wl} ${WING.TE_Y - 4} L${cx - WING.ROOT_X} ${WING.TE_Y} Z"/>`);
    out.push(`<path d="M${cx + WING.ROOT_X} ${WING.LE_Y} L${wr} ${WING.LE_Y + 8} L${wr} ${WING.TE_Y - 4} L${cx + WING.ROOT_X} ${WING.TE_Y} Z"/>`);
    const vtail = surfaces.some((s) => s.role === 'vtail');
    // flying wing: elevons and no tail plane (with a yaw servo the rudder sits at the end of the body, in the fin)
    const tailless = surfaces.some((s) => s.role === 'elevon') && !surfaces.some((s) => ['elevator', 'vtail'].includes(s.role));
    if (!tailless) {
        const top = tailY + (vtail ? 6 : 4);
        out.push(`<path d="M${cx - TAIL.HALF_SPAN} ${top} L${cx + TAIL.HALF_SPAN} ${top} L${cx + TAIL.HALF_SPAN} ${tailY + TAIL.DEPTH} L${cx - TAIL.HALF_SPAN} ${tailY + TAIL.DEPTH} Z"/>`);
    }
    out.push('</g>');
    // Flight direction arrow, as in the preset images
    out.push(`<path fill="#ffffff" d="M${cx} 34 l9 14 h-5 v16 h-8 v-16 h-5 z"/>`);

    surfaces.forEach((s, i) => out.push(surfaceSvg(s, state[s.id] || {}, i)));
    out.push('</svg>');
    return out.join('');
}

export { renderAvatar, escapeXml, COLORS as AVATAR_COLORS };
