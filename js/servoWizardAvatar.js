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

function colorOf(s) {
    if (s.role === 'elevon') return COLORS['aileron' + s.side];
    if ((s.role === 'aileron' || s.role === 'flap') && !s.side) return COLORS[s.role + 'R'];
    if (s.role === 'aileron' || s.role === 'flap') return COLORS[s.role + s.side];
    if (s.role === 'vtail') return COLORS['vtail' + s.side];
    if (s.role === 'elevator' || s.role === 'rudder' || s.role === 'spoiler' || s.role === 'gimbal' || s.role === 'free') return COLORS[s.role];
    return COLORS.option;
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

function arrowFor(s, deflection) {
    if (!deflection) return '';
    if (s.kind === 'flap' || s.kind === 'tilt') return deflection > 0 ? '▲' : '▼';
    if (s.kind === 'side' || s.kind === 'pan' || s.kind === 'roll') return deflection > 0 ? '▶' : '◀';
    if (s.kind === 'ext') return deflection > 0 ? '⬇' : '⬆';
    return deflection > 0 ? '+' : '−';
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
        out.push(`<path d="M${cx - TAIL.HALF_SPAN} ${tailY + (vtail ? 6 : 4)} L${cx + TAIL.HALF_SPAN} ${tailY + (vtail ? 6 : 4)} L${cx + TAIL.HALF_SPAN} ${tailY + TAIL.DEPTH} L${cx - TAIL.HALF_SPAN} ${tailY + TAIL.DEPTH} Z"/>`);
    }
    out.push('</g>');
    // Flight direction arrow, as in the preset images
    out.push(`<path fill="#ffffff" d="M${cx} 34 l9 14 h-5 v16 h-8 v-16 h-5 z"/>`);

    surfaces.forEach((s, i) => {
        const st = state[s.id] || {};
        const r = shapeOf(s, i);
        const cls = ['servo-wizard-surface'];
        if (st.selected) cls.push('is-selected');
        if (st.assigned) cls.push('is-assigned');
        if (st.pending) cls.push('is-pending');
        if (st.error) cls.push('is-error');
        if (st.deflection) cls.push('is-moving');
        out.push(`<g class="${cls.join(' ')}" data-surface="${escapeXml(s.id)}" tabindex="0" role="button">`);
        // one servo for both ailerons: the left one too, its arrow the other way (+1 = right up, left down)
        if (s.avatar && s.avatar.both) {
            const l = shapeOf(Object.assign({}, s, { side: 'L' }), i);
            out.push(`<rect x="${l.x.toFixed(1)}" y="${l.y.toFixed(1)}" width="${Math.max(4, l.w).toFixed(1)}" height="${l.h.toFixed(1)}" rx="2" fill="${COLORS.aileronL}"/>`);
            const la = arrowFor(s, -(st.deflection || 0));
            if (la) out.push(`<text class="servo-wizard-surface-arrow" x="${(l.x + l.w / 2).toFixed(1)}" y="${(l.y + l.h + 13).toFixed(1)}" text-anchor="middle">${la}</text>`);
        }
        out.push(`<rect x="${r.x.toFixed(1)}" y="${r.y.toFixed(1)}" width="${Math.max(4, r.w).toFixed(1)}" height="${r.h.toFixed(1)}" rx="2" fill="${colorOf(s)}"/>`);
        let text = st.label || '';
        if (!text && s.role === 'gimbal') text = GIMBAL_SHORT[s.kind];
        if (!text && s.role === 'free') text = s.name || '';
        const arrow = arrowFor(s, st.deflection);
        const tx = r.x + r.w / 2, ty = r.y + r.h / 2 + 4;
        if (text) out.push(`<text class="servo-wizard-surface-label" x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle">${escapeXml(text)}</text>`);
        if (arrow) {
            // arrow next to the surface: behind the trailing edge for wing and tail, else above
            const zone = s.avatar && s.avatar.zone;
            let ax = tx, ay = r.y - 3;
            if (zone === 'wing' || zone === 'tail') ay = r.y + r.h + 13;
            if (zone === 'fin') { ax = r.x + r.w + 10; ay = ty; }
            out.push(`<text class="servo-wizard-surface-arrow" x="${ax.toFixed(1)}" y="${ay.toFixed(1)}" text-anchor="middle">${arrow}</text>`);
        }
        out.push('</g>');
    });
    out.push('</svg>');
    return out.join('');
}

export { renderAvatar, COLORS as AVATAR_COLORS, VIEW as AVATAR_VIEW };
