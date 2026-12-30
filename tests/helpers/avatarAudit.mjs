/**
 * Checks of a transmitter avatar, independent of the code that draws it: auditDrawing() reads the
 * data file of js/radioSetup/drawings, auditSvg() reads nothing but the finished markup. Both return
 * a list of findings in plain words, empty = fine. Used by tests/radio-avatar-drawings.test.mjs.
 */

import { byCodeUnit } from '../../js/radioSetup/util.js';

// ---- data --------------------------------------------------------------------------------------

const ROLES = ['part', 'panel', 'edge', 'grip', 'screen', 'key'];
const KEYS = {
    drawing: ['source', 'front', 'top', 'controls'],
    front: ['height', 'behind', 'body', 'details', 'sticks', 'trims'],
    top: ['depth', 'behind', 'body', 'details'],
    shape: ['role', 'd', 'rect', 'circle', 'line', 'rot', 'mirror'],
    stick: ['x', 'y', 'r'],
    trim: ['x', 'y', 'orient', 'len', 'rot', 'name'],
    control: ['face', 'x', 'y', 'basis', 'label', 'on', 'form', 'size', 'r', 'orient', 'len', 'rot', 'points', 'verified', 'side', 'sym'],
};
const PATH = /^M[-\d.,\s]+(?:[MLHVQC][-\d.,\s]+|Z\s*)*$/;
const ARGS = { M: 2, L: 2, H: 1, V: 1, Q: 4, C: 6, Z: 0 };

// Path as polygon (curves in 12 steps); throws on anything but absolute M L H V Q C Z.
export function pathPoints(d) {
    if (typeof d !== 'string' || !PATH.test(d)) throw new Error('path may hold absolute M L H V Q C Z only and starts with M');
    const out = [];
    let p = [0, 0];
    for (const [, cmd, rest] of d.matchAll(/([A-Z])([^A-Z]*)/g)) {
        const v = (rest.match(/-?\d*\.?\d+/g) || []).map(Number);
        if (cmd === 'Z') continue;
        if (!v.length || v.length % ARGS[cmd]) throw new Error(`wrong number of values after ${cmd}`);
        for (let i = 0; i < v.length; i += ARGS[cmd]) {
            const a = v.slice(i, i + ARGS[cmd]);
            if (cmd === 'H') p = [a[0], p[1]];
            else if (cmd === 'V') p = [p[0], a[0]];
            else if (cmd === 'M' || cmd === 'L') p = a;
            else {
                const c = [p];
                for (let k = 0; k < a.length; k += 2) c.push([a[k], a[k + 1]]);
                for (let s = 1; s <= 12; s++) {
                    let q = c;
                    while (q.length > 1) q = q.slice(1).map((e, k) => [q[k][0] + (e[0] - q[k][0]) * (s / 12), q[k][1] + (e[1] - q[k][1]) * (s / 12)]);
                    out.push(q[0]);
                }
                p = c[c.length - 1];
                continue;
            }
            out.push(p);
        }
    }
    return out;
}

// How far a point lies outside a polygon, 0 = inside.
export function outside(polygon, [x, y]) {
    let inside = false;
    let near = Infinity;
    polygon.forEach((a, i) => {
        const b = polygon[(i + 1) % polygon.length];
        if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
        const len2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
        const t = len2 ? Math.max(0, Math.min(1, ((x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])) / len2)) : 0;
        near = Math.min(near, Math.hypot(a[0] + t * (b[0] - a[0]) - x, a[1] + t * (b[1] - a[1]) - y));
    });
    return { out: inside ? 0 : near, edge: near };
}

function shapePoints(s) {
    if (s.rect) {
        const [x, y, w, h] = s.rect;
        const a = ((s.rot || 0) * Math.PI) / 180;
        return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [
            x + w / 2 + (i * w * Math.cos(a) - j * h * Math.sin(a)) / 2, y + h / 2 + (i * w * Math.sin(a) + j * h * Math.cos(a)) / 2]);
    }
    if (s.circle) return [0, 1, 2, 3].map((k) => [s.circle[0] + s.circle[2] * Math.cos((k * Math.PI) / 2), s.circle[1] + s.circle[2] * Math.sin((k * Math.PI) / 2)]);
    if (s.line) return [s.line.slice(0, 2), s.line.slice(2)];
    return pathPoints(s.d);
}

// row: entry of RADIOS (js/radioSetup/radios.js) the drawing belongs to.
export function auditDrawing(row, drawing) {
    const found = [];
    const bad = (text) => found.push(text);
    const number = (v) => typeof v === 'number' && Number.isFinite(v);
    const numbers = (v, ...counts) => Array.isArray(v) && counts.includes(v.length) && v.every(number);
    const onlyKeys = (o, kind, where) => {
        if (!o || typeof o !== 'object') { bad(`${where}: missing`); return false; }
        Object.keys(o).filter((k) => !KEYS[kind].includes(k)).forEach((k) => bad(`${where}: unknown key "${k}"`));
        return true;
    };
    if (!onlyKeys(drawing, 'drawing', 'drawing')) return found;
    if (typeof drawing.source !== 'string' || drawing.source.length < 40) bad('source: says nothing about where shape and places come from');
    if (!onlyKeys(drawing.front, 'front', 'front') || (drawing.top !== null && !onlyKeys(drawing.top, 'top', 'top'))) return found;

    const bodies = {};
    const faces = drawing.top === null ? ['front'] : ['front', 'top'];
    faces.forEach((face) => {
        const f = drawing[face];
        const size = face === 'front' ? f.height : f.depth;
        const range = face === 'front' ? [40, 115] : [20, 45];
        if (!number(size) || size < range[0] || size > range[1]) bad(`${face}: ${face === 'front' ? 'height' : 'depth'} ${size} not within ${range.join('..')}`);
        try {
            bodies[face] = pathPoints(f.body);
            if (!/Z\s*$/.test(f.body)) bad(`${face}.body: not closed (Z)`);
            const xs = bodies[face].map((p) => p[0]);
            const ys = bodies[face].map((p) => p[1]);
            if (Math.min(...xs) < -1 || Math.max(...xs) > 101) bad(`${face}.body: x beyond 0..100`);
            if (face === 'front') {
                if (Math.min(...xs) > 1 || Math.max(...xs) < 99) bad('front.body: not 100 wide (the width of the housing is the unit)');
                if (Math.min(...ys) < -0.5 || Math.min(...ys) > 1) bad('front.body: upper edge not at y 0');
                if (Math.abs(Math.max(...ys) - size) > 4) bad(`front.body: lower edge ${Math.max(...ys)} does not fit height ${size}`);
            } else {
                if (Math.min(...ys) > 0 || Math.min(...ys) < -12) bad('top.body: front edge not at y 0 (down to -12 to close behind the front face)');
                if (Math.abs(Math.max(...ys) - size) > 2) bad(`top.body: rear edge ${Math.max(...ys)} does not fit depth ${size}`);
            }
        } catch (e) {
            bad(`${face}.body: ${e.message}`);
            bodies[face] = null;
        }
        ['behind', 'details'].forEach((list) => {
            if (!Array.isArray(f[list])) { bad(`${face}.${list}: not a list`); return; }
            f[list].forEach((s, i) => {
                const where = `${face}.${list}[${i}]`;
                if (!onlyKeys(s, 'shape', where)) return;
                if (!ROLES.includes(s.role)) bad(`${where}: unknown role "${s.role}"`);
                const kinds = ['d', 'rect', 'circle', 'line'].filter((k) => s[k] !== undefined);
                if (kinds.length !== 1) { bad(`${where}: needs exactly one of d, rect, circle, line`); return; }
                if ((s.rect && !numbers(s.rect, 4, 5)) || (s.circle && !numbers(s.circle, 3)) || (s.line && !numbers(s.line, 4))) { bad(`${where}: wrong numbers`); return; }
                if (s.rect && !(s.rect[2] > 0 && s.rect[3] > 0)) bad(`${where}: rect without size`);
                if (s.rot !== undefined && !(s.rect && number(s.rot))) bad(`${where}: rot only for rect`);
                if (s.mirror !== undefined && s.mirror !== true) bad(`${where}: mirror is true or left out`);
                let points;
                try { points = shapePoints(s); } catch (e) { bad(`${where}: ${e.message}`); return; }
                const low = face === 'front' ? -26 : -12;
                const high = face === 'front' ? size + 8 : size + 12;
                if (points.some(([x, y]) => x < -8 || x > 108 || y < low || y > high)) bad(`${where}: beyond the canvas (x -8..108, y ${low}..${high})`);
                if (list === 'details' && bodies[face] && s.role !== 'part') {
                    // Above its upper edge a screen unit may stand out of the front.
                    const far = Math.max(0, ...points.filter((p) => face === 'top' || p[1] >= 0).map((p) => outside(bodies[face], p).out));
                    if (far > 1.5) bad(`${where}: ${s.role} reaches ${far.toFixed(1)} beyond the body`);
                }
            });
        });
    });

    const { sticks, trims } = drawing.front;
    if (!Array.isArray(sticks) || sticks.length !== 2) bad('front.sticks: two gimbals, left first');
    else {
        sticks.forEach((s, i) => {
            if (!onlyKeys(s, 'stick', `sticks[${i}]`)) return;
            if (![s.x, s.y, s.r].every(number) || s.r < 6 || s.r > 18) { bad(`sticks[${i}]: wrong numbers (r 6..18)`); return; }
            if (bodies.front && [0, 1, 2, 3].some((k) => outside(bodies.front, [s.x + s.r * Math.cos((k * Math.PI) / 2), s.y + s.r * Math.sin((k * Math.PI) / 2)]).out > 0.5)) bad(`sticks[${i}]: gimbal reaches beyond the body`);
        });
        if (!(sticks[0].x < 50 && sticks[1].x > 50)) bad('front.sticks: left gimbal first');
    }
    if (!Array.isArray(trims)) bad('front.trims: not a list');
    else {
        trims.forEach((t, i) => {
            const where = `trims[${i}]`;
            if (!onlyKeys(t, 'trim', where)) return;
            if (!number(t.x) || !number(t.y) || !['h', 'v', 'pad'].includes(t.orient)) bad(`${where}: x, y and orient h, v or pad`);
            else if (bodies.front && outside(bodies.front, [t.x, t.y]).out > 0) bad(`${where}: outside the body`);
            if (t.name !== undefined && !/^T\d$/.test(t.name)) bad(`${where}: name "${t.name}" is not T1..T9`);
            if ((t.len !== undefined && !(t.len > 0)) || (t.rot !== undefined && !number(t.rot))) bad(`${where}: wrong numbers`);
        });
        const names = trims.map((t) => t.name).filter(Boolean);
        if (new Set(names).size !== names.length) bad('front.trims: a name twice');
    }

    if (!drawing.controls || typeof drawing.controls !== 'object') { bad('controls: missing'); return found; }
    const inventory = new Map(row.switches.concat(row.pots).map((e) => e.split(':')));
    [...inventory.keys()].filter((name) => !drawing.controls[name]).forEach((name) => bad(`controls: ${name} (${inventory.get(name)}) of radios.js missing`));
    const labels = [];
    Object.entries(drawing.controls).forEach(([name, c]) => {
        const type = inventory.get(name);
        if (!type) { bad(`controls: ${name} is not in radios.js`); return; }
        if (!onlyKeys(c, 'control', name)) return;
        labels.push(c.label || name);
        if (c.label !== undefined && !/^[A-Z0-9]{1,5}$/.test(c.label)) bad(`${name}: label "${c.label}" is no element name`);
        if (!['photo', 'manual', 'checked', 'unknown'].includes(c.basis)) bad(`${name}: basis photo, manual, checked or unknown`);
        if (c.basis === 'unknown') {
            if (c.face !== undefined || c.x !== undefined || c.y !== undefined || c.points !== undefined) bad(`${name}: unknown, but has a place`);
            return;
        }
        if (!faces.includes(c.face)) { bad(`${name}: face ${faces.join(' or ')}`); return; }
        const places = c.points || [[c.x, c.y]];
        if (c.points && (type !== 'MULTIPOS' || c.points.length !== 6 || c.x !== undefined)) bad(`${name}: points are for the 6 buttons of a MULTIPOS element, instead of x, y`);
        if (!places.every((p) => numbers(p, 2))) { bad(`${name}: place without numbers`); return; }
        const size = c.face === 'front' ? drawing.front.height : drawing.top.depth;
        const slack = c.on || type === 'SLIDER' || c.orient || c.form === 'wheel' ? 4 : 0;
        places.forEach((p) => {
            if (!bodies[c.face]) return;
            const at = outside(bodies[c.face], p);
            if (at.out > slack) bad(`${name}: ${at.out.toFixed(1)} outside the body (${c.face})`);
            if (c.on === 'side' && at.edge > 5) bad(`${name}: on the side, but ${at.edge.toFixed(1)} away from the outline`);
            if (c.on === 'rear' && (c.face !== 'top' || p[1] < size - 4)) bad(`${name}: on the rear, so face top and y near ${size}`);
        });
        if (c.on !== undefined && !['rear', 'side', 'trim', 'stick'].includes(c.on)) bad(`${name}: on rear, side, trim or stick`);
        if (c.on === 'stick' && (c.face !== 'front' || !(drawing.front.sticks || []).some((s) => Math.hypot(s.x - c.x, s.y - c.y) < s.r))) bad(`${name}: on a stick, but no stick at its place`);
        if (c.on === 'trim' && (type !== 'TOGGLE' || c.face !== 'front' || !(drawing.front.trims || []).some((t) => Math.hypot(t.x - c.x, t.y - c.y) <= 1.5))) bad(`${name}: on a trim, but no trim at its place`);
        if (c.form !== undefined && c.form !== (type === '2POS' ? 'button' : 'wheel')) bad(`${name}: form "${c.form}" does not fit ${type}`);
        if (c.form === 'wheel' && (/POS|TOGGLE|FS/.test(type) || !numbers(c.size, 2))) bad(`${name}: a wheel is a pot or slider with size [w, h]`);
        if (type === 'SLIDER' && !c.form && !['h', 'v'].includes(c.orient)) bad(`${name}: slider without orient h or v`);
        ['r', 'len', 'rot'].forEach((k) => { if (c[k] !== undefined && !number(c[k])) bad(`${name}: ${k} is no number`); });
        if (c.sym !== undefined && !numbers(c.sym, 2)) bad(`${name}: sym is [x, y]`);
        if (c.side !== undefined && !['left', 'right'].includes(c.side)) bad(`${name}: side left or right`);
        if (c.verified !== undefined && typeof c.verified !== 'boolean') bad(`${name}: verified is true, false or left out`);
    });
    labels.filter((l, i) => labels.indexOf(l) !== i).forEach((l) => bad(`controls: name ${l} twice`));
    return found;
}

// ---- markup --------------------------------------------------------------------------------------

// Flat list of elements with the classes of all groups around them.
export function parseSvg(svg) {
    const out = [];
    const stack = [];
    const tag = /<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>([^<]*)/g;
    for (const [, close, name, rest, self, content] of svg.matchAll(tag)) {
        if (close) { stack.pop(); continue; }
        const attr = {};
        for (const [, k, v] of rest.matchAll(/([\w:-]+)="([^"]*)"/g)) attr[k] = v;
        const el = { name, attr, text: content, cls: (attr.class || '').split(/\s+/).filter(Boolean), parents: stack.slice() };
        out.push(el);
        if (!self) stack.push(el);
    }
    return out;
}

const num = (el, key) => Number(el.attr[key] || 0);
const inClass = (el, cls) => el.cls.includes(cls) || el.parents.some((p) => p.cls.includes(cls));
const group = (el, cls) => el.parents.find((p) => p.cls.includes(cls));

// Corner points of an element; text: 0.62 em per character (a W 0.95), cap height 0.72 em.
function outline(el) {
    if (el.name === 'rect') {
        let pts = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([i, j]) => [num(el, 'x') + i * num(el, 'width'), num(el, 'y') + j * num(el, 'height')]);
        const turned = el.parents.find((p) => /^rotate/.test(p.attr.transform || ''));
        if (turned) {
            const [deg, cx, cy] = turned.attr.transform.match(/-?[\d.]+/g).map(Number);
            const a = (deg * Math.PI) / 180;
            pts = pts.map(([x, y]) => [cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a), cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a)]);
        }
        return pts;
    }
    if (el.name === 'circle' || el.name === 'ellipse') {
        const rx = num(el, el.name === 'circle' ? 'r' : 'rx');
        const ry = num(el, el.name === 'circle' ? 'r' : 'ry');
        return Array.from({ length: 40 }, (_, k) => [num(el, 'cx') + rx * Math.cos((k * Math.PI) / 20), num(el, 'cy') + ry * Math.sin((k * Math.PI) / 20)]);
    }
    const size = num(el, 'font-size');
    const w = (el.text.length * 0.62 + (el.text.split('W').length - 1) * 0.33) * size;
    const x = num(el, 'x') - (el.attr['text-anchor'] === 'middle' ? w / 2 : 0);
    return [[x, num(el, 'y') - 0.72 * size], [x + w, num(el, 'y') - 0.72 * size], [x + w, num(el, 'y')], [x, num(el, 'y')]];
}

// Overlap depth of two convex outlines (separating axis test), <= 0 = apart.
function overlap(a, b) {
    let least = Infinity;
    for (const pts of [a, b]) {
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i];
            const q = pts[(i + 1) % pts.length];
            const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
            if (!len) continue;
            const axis = [(q[1] - p[1]) / len, (p[0] - q[0]) / len];
            const span = (list) => {
                const v = list.map((e) => e[0] * axis[0] + e[1] * axis[1]);
                return [Math.min(...v), Math.max(...v)];
            };
            const [a0, a1] = span(a);
            const [b0, b1] = span(b);
            least = Math.min(least, Math.min(a1, b1) - Math.max(a0, b0));
            if (least <= 0) return least;
        }
    }
    return least;
}

// What must keep apart: { what, owner, el, pts }. Parts of one owner belong together.
export function svgItems(svg) {
    const els = parseSvg(svg);
    const items = [];
    // under: what may cover it: the switch a trim is pressed for, the elements at the end of a stick with their names
    const add = (what, owner, el) => items.push({ what, owner, el, under: ((group(el, 'radio-avatar-analog') || group(el, 'radio-avatar-stick') || { attr: {} }).attr['data-under'] || '').split(' ').filter(Boolean), pts: outline(el) });
    els.forEach((el) => {
        const doubt = group(el, 'unverified');
        const sw = doubt && doubt.attr['data-el'] ? `analog ${doubt.attr['data-el']}` : el.attr['data-sw'] || (group(el, 'radio-avatar-switch') || { attr: {} }).attr['data-sw'];
        if (el.cls.includes('radio-avatar-body-sw')) add('symbol', sw, el);
        else if (el.cls.includes('radio-avatar-dot')) add('dot', sw, el);
        else if (el.cls.includes('radio-avatar-name')) add('name', sw, el);
        else if (el.cls.includes('radio-avatar-unverified-ring')) add('ring', sw, el);
        else if (el.cls.includes('radio-avatar-unverified-mark')) add('question mark', sw, el);
        else if (el.name === 'rect' && group(el, 'radio-avatar-btn')) add('button', sw, el);
        else if (el.cls.includes('radio-avatar-label')) add('label', `label ${el.text}`, el);
        else if (el.name === 'circle' && group(el, 'radio-avatar-place')) add('place', group(el, 'radio-avatar-place').attr['data-el'], el);
        else if (el.cls.includes('radio-avatar-box')) add('callout', `callout ${group(el, 'radio-avatar-callout').attr['data-sw']}`, el);
        else if (el.name === 'ellipse' && group(el, 'radio-avatar-ghost')) add('mark', `mark ${group(el, 'radio-avatar-ghost').attr['data-el']}`, el);
        else if (['circle', 'ellipse'].includes(el.name) && group(el, 'radio-avatar-stick')) add('stick', Number(el.attr.cx) < 650 ? 'left stick' : 'right stick', el);
        else if (['circle', 'rect'].includes(el.name) && group(el, 'radio-avatar-analog')) add('analog', `analog ${group(el, 'radio-avatar-analog').attr['data-el'] || `trim #${els.indexOf(group(el, 'radio-avatar-analog'))}`}`, el);
    });
    return { els, items };
}

const mayCover = (item, owner) => item.under.includes(owner.replace(/^(analog|label) /, ''));

function segments(el) {
    const p = el.name === 'line'
        ? [[num(el, 'x1'), num(el, 'y1')], [num(el, 'x2'), num(el, 'y2')]]
        : el.attr.points.trim().split(/\s+/).map((q) => q.split(',').map(Number));
    return p.slice(1).map((q, i) => [p[i], q]);
}

// A line as a strip 1 wide, so that overlap() can measure it.
function strip([a, b]) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const n = [(b[1] - a[1]) / len / 2, (a[0] - b[0]) / len / 2];
    return [[a[0] + n[0], a[1] + n[1]], [b[0] + n[0], b[1] + n[1]], [b[0] - n[0], b[1] - n[1]], [a[0] - n[0], a[1] - n[1]]];
}

const cross = ([a, b], [c, d]) => {
    const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
};

// A leader this close to a name seems to strike it out.
const NAME_ROOM = 9;

// Upper end of a shape of the drawing in the markup.
const upperEnd = (el) => {
    if (el.name === 'rect') return num(el, 'y');
    if (el.name === 'line') return Math.min(num(el, 'y1'), num(el, 'y2'));
    if (el.name === 'ellipse') return num(el, 'cy') - num(el, 'ry');
    return Math.min(...pathPoints(el.attr.d).map((p) => p[1]));
};

export function auditSvg(svg) {
    const found = [];
    const { els, items } = svgItems(svg);
    const [, , width, height] = els[0].attr.viewBox.split(' ').map(Number);
    if (/NaN|undefined|Infinity/.test(svg)) found.push('NaN, undefined or Infinity in the markup');
    items.forEach((a, i) => {
        if (a.pts.some(([x, y]) => x < 0 || y < 0 || x > width || y > height)) found.push(`${a.owner} ${a.what} beyond the canvas`);
        items.slice(i + 1).forEach((b) => {
            if (mayCover(a, b.owner) || mayCover(b, a.owner)) return;
            if (a.owner === b.owner) {
                const pair = [a.what, b.what].sort(byCodeUnit).join(' ');
                // Within one symbol: dots, buttons and name apart; dots of the 6-position ring touch the body.
                if (['dot dot', 'dot name', 'button button', 'place symbol', 'button place'].includes(pair) && overlap(a.pts, b.pts) > 0.2) found.push(`${a.owner}: ${a.what} over ${b.what}`);
                return;
            }
            if (overlap(a.pts, b.pts) > 0.2) found.push(`${a.owner} ${a.what} over ${b.owner} ${b.what}`);
        });
    });
    const names = items.filter((i) => i.what === 'label');
    els.filter((el) => el.cls.includes('radio-avatar-shape-screen') && el.name === 'rect').forEach((screen) => {
        names.filter((l) => overlap(l.pts, outline(screen)) > 0.2).forEach((l) => found.push(`${l.owner} on a screen`));
    });
    // The front face in the shoulder view is cut off at the lower end only.
    const cut = els.find((el) => el.name === 'rect' && el.parents.some((p) => p.name === 'clipPath'));
    if (cut && els.some((el) => el.parents.some((p) => p.attr['clip-path']) && upperEnd(el) < num(cut, 'y'))) found.push('front face cut off at its upper end: open lines');
    items.filter((i) => i.what === 'name').forEach((name) => {
        const body = items.find((i) => i.what === 'symbol' && i.owner === name.owner);
        const r = body.el.name === 'circle' ? num(body.el, 'r') : num(body.el, 'width') / 2;
        const cx = body.el.name === 'circle' ? num(body.el, 'cx') : num(body.el, 'x') + r;
        const cy = body.el.name === 'circle' ? num(body.el, 'cy') : num(body.el, 'y') + r;
        if (name.pts.some(([x, y]) => (body.el.name === 'circle' ? Math.hypot(x - cx, y - cy) : Math.max(Math.abs(x - cx), Math.abs(y - cy))) > r)) found.push(`${name.owner}: name wider than its symbol`);
    });
    const lines = els.filter((el) => el.cls.includes('radio-avatar-leader') || (el.name === 'line' && group(el, 'radio-avatar-place')))
        .map((el) => ({ owner: el.attr['data-el'] || group(el, 'radio-avatar-place').attr['data-el'], leader: el.cls.includes('radio-avatar-leader'), segs: segments(el) }));
    lines.forEach((l, i) => {
        if (l.segs.flat().some(([x, y]) => x < 0 || y < 0 || x > width || y > height)) found.push(`line of ${l.owner} beyond the canvas`);
        items.filter((it) => ![l.owner, `callout ${l.owner}`, `analog ${l.owner}`].includes(it.owner)).forEach((it) => {
            if (mayCover(it, l.owner)) return;
            if (l.segs.some((s) => overlap(strip(s), it.pts) > 0.2)) found.push(`${l.leader ? 'leader' : 'link'} of ${l.owner} over ${it.owner} ${it.what}`);
        });
        if (l.leader) {
            names.forEach((name) => {
                const [[x0, y0], , [x1, y1]] = name.pts;
                const near = [[x0 - NAME_ROOM, y0 - NAME_ROOM], [x1 + NAME_ROOM, y0 - NAME_ROOM], [x1 + NAME_ROOM, y1 + NAME_ROOM], [x0 - NAME_ROOM, y1 + NAME_ROOM]];
                if (l.segs.some((s) => overlap(strip(s), near) > 0.7)) found.push(`leader of ${l.owner} close to ${name.owner}`);
            });
        }
        lines.slice(i + 1).forEach((m) => {
            if (m.owner !== l.owner && l.segs.some((s) => m.segs.some((t) => cross(s, t)))) found.push(`lines of ${l.owner} and ${m.owner} cross`);
        });
    });
    return found;
}

// Texts on the drawing itself (callouts and the note below left out).
export function svgTexts(svg) {
    return parseSvg(svg).filter((el) => el.name === 'text' && !inClass(el, 'radio-avatar-callout') && !el.cls.includes('radio-avatar-note')).map((el) => el.text);
}
