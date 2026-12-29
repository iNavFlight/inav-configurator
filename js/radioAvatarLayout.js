'use strict';

// Geometry of the transmitter avatar: where the switch symbols, names, callout boxes and leader
// lines go, so that none of them overlap. Pure and deterministic, canvas units in and out, nothing
// about radios or markup. Used by js/radioAvatarSvg.js.
//
// Shapes are circles { x, y, r } or boxes { x0, y0, x1, y1 }, each with a name; shapes of one
// group belong together and may touch.

export const CLEARANCE = 3;

const isCircle = (s) => s.r !== undefined;

export function shifted(s, dx, dy) {
    return isCircle(s) ? { ...s, x: s.x + dx, y: s.y + dy } : { ...s, x0: s.x0 + dx, y0: s.y0 + dy, x1: s.x1 + dx, y1: s.y1 + dy };
}

function circleBoxGap(c, b) {
    const dx = Math.max(b.x0 - c.x, c.x - b.x1);
    const dy = Math.max(b.y0 - c.y, c.y - b.y1);
    const outside = dx > 0 && dy > 0 ? Math.hypot(dx, dy) : Math.max(dx, dy);
    return outside - c.r;
}

// Free distance between two shapes, negative when they overlap.
export function shapeGap(a, b) {
    if (isCircle(a) && isCircle(b)) return Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r;
    if (isCircle(a)) return circleBoxGap(a, b);
    if (isCircle(b)) return circleBoxGap(b, a);
    const dx = Math.max(a.x0 - b.x1, b.x0 - a.x1);
    const dy = Math.max(a.y0 - b.y1, b.y0 - a.y1);
    return dx > 0 && dy > 0 ? Math.hypot(dx, dy) : Math.max(dx, dy);
}

// Does the segment p-q come closer to the shape than margin?
export function segmentHits(p, q, s, margin = 0) {
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    if (isCircle(s)) {
        const len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, ((s.x - p[0]) * dx + (s.y - p[1]) * dy) / len2)) : 0;
        return Math.hypot(p[0] + t * dx - s.x, p[1] + t * dy - s.y) < s.r + margin;
    }
    // Part of the segment inside the grown box; touching an edge counts as free.
    let t0 = 0;
    let t1 = 1;
    const clip = (start, d, low, high) => {
        if (d === 0) {
            if (start <= low || start >= high) t1 = -1;
            return;
        }
        const a = (low - start) / d;
        const b = (high - start) / d;
        t0 = Math.max(t0, Math.min(a, b));
        t1 = Math.min(t1, Math.max(a, b));
    };
    clip(p[0], dx, s.x0 - margin, s.x1 + margin);
    if (t1 - t0 > 1e-6) clip(p[1], dy, s.y0 - margin, s.y1 + margin);
    return t1 - t0 > 1e-6;
}

export function segmentsCross(a, b, c, d) {
    const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

// Positions next to the wanted ones, in the given order, at least dist[i] between i and i + 1, with
// the smallest sum of squared shifts (pool adjacent violators).
export function spread(wanted, dist) {
    const offsets = [0];
    dist.forEach((d) => offsets.push(offsets[offsets.length - 1] + d));
    const pools = [];
    wanted.forEach((w, i) => {
        pools.push({ sum: w - offsets[i], count: 1 });
        while (pools.length > 1) {
            const b = pools[pools.length - 1];
            const a = pools[pools.length - 2];
            if (a.sum / a.count <= b.sum / b.count) break;
            pools.splice(-2, 2, { sum: a.sum + b.sum, count: a.count + b.count });
        }
    });
    const out = [];
    pools.forEach((p) => { for (let k = 0; k < p.count; k++) out.push(p.sum / p.count + offsets[out.length]); });
    return out;
}

// Centres of a block of buttons, at least pitch apart in x or y, near their true places. Buttons
// whose heights follow each other within rowTolerance form a row and are put in line.
export function spreadButtons(points, pitch, rowTolerance) {
    const apart = points.every((a, i) => points.slice(i + 1).every((b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) >= pitch));
    if (apart) return points.map((p) => p.slice());
    const rows = [];
    points.map((p, i) => ({ i, x: p[0], y: p[1] })).sort((a, b) => a.y - b.y || a.x - b.x).forEach((p) => {
        // In a row (level or slanted) the next button is farther to the side than below.
        const row = rows[rows.length - 1];
        const last = row && row[row.length - 1];
        if (row && p.y - last.y <= rowTolerance && (p.y === last.y || Math.abs(p.x - last.x) > p.y - last.y)) row.push(p);
        else rows.push([p]);
    });
    const ys = spread(rows.map((row) => row.reduce((s, p) => s + p.y, 0) / row.length), rows.slice(1).map(() => pitch));
    const out = [];
    rows.forEach((row, r) => {
        row.sort((a, b) => a.x - b.x);
        const xs = spread(row.map((p) => p.x), row.slice(1).map(() => pitch));
        row.forEach((p, k) => { out[p.i] = [xs[k], ys[r]]; });
    });
    return out;
}

// ---- symbols -------------------------------------------------------------------------------

export const PLACE_R = 5;   // the mark of an element's place
const LINK_MIN = 8;   // visible part of a link between mark and symbol

// symbols: [{ name, x, y, reach, shapes, fixed, over }] with the true place (x, y), shapes of the symbol
// when it stands right there, reach = distance up to which the symbol still covers its true place
// well; fixed = { x, y } given by the drawing; over = the one blocked shape it may cover (a trim that
// is pressed to work the switch). blocked: shapes no symbol may touch; avoid:
// [{ ...shape, cost }] better not covered. mirrorX: x of the drawing's axis; symbols whose true
// places mirror each other move mirrored. bounds: { x0, y0, x1 }, floor: y symbols should stay above.
// Returns [{ dx, dy, linked }]: linked = the symbol stands beside its true place, which then needs
// a mark and a link line.
export function placeSymbols(symbols, { blocked, avoid, mirrorX, bounds, floor }) {
    const pos = symbols.map((s) => (s.fixed ? { dx: s.fixed.x - s.x, dy: s.fixed.y - s.y } : { dx: 0, dy: 0 }));
    const linked = (i) => Math.hypot(pos[i].dx, pos[i].dy) > symbols[i].reach;
    const at = (i) => symbols[i].shapes.map((s) => shifted(s, pos[i].dx, pos[i].dy));
    const place = (i) => ({ x: symbols[i].x, y: symbols[i].y, r: PLACE_R });
    const blockers = symbols.map((s) => blocked.filter((b) => b !== s.over));

    // Units: single symbols or mirrored pairs.
    const units = [];
    const taken = new Set();
    symbols.forEach((s, i) => {
        if (taken.has(i) || s.fixed) return;
        const twin = symbols.findIndex((t, j) => j > i && !taken.has(j) && !t.fixed && t.reach === s.reach && t.shapes.length === s.shapes.length
            && Math.abs(t.x + s.x - 2 * mirrorX) < 4 && Math.abs(t.y - s.y) < 4 && Math.abs(s.x - mirrorX) > 1);
        taken.add(i);
        if (twin >= 0) taken.add(twin);
        units.push(twin >= 0 ? [i, twin] : [i]);
    });
    const move = (unit, dx, dy) => unit.forEach((i, k) => { pos[i] = { dx: k ? -dx : dx, dy }; });

    // 1. Push overlapping symbols apart evenly, starting at the true places.
    for (let round = 0; round < 120; round++) {
        const push = symbols.map(() => [0, 0]);
        let moved = false;
        const shapes = symbols.map((_, i) => at(i));
        const repel = (i, a, b, share) => {
            const gap = shapeGap(a, b);
            if (gap >= CLEARANCE) return;
            const ca = isCircle(a) ? [a.x, a.y] : [(a.x0 + a.x1) / 2, (a.y0 + a.y1) / 2];
            const cb = isCircle(b) ? [b.x, b.y] : [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
            const d = Math.hypot(ca[0] - cb[0], ca[1] - cb[1]) || 1;
            const step = (CLEARANCE - gap + 0.05) * share;
            push[i][0] += ((ca[0] - cb[0]) / d) * step;
            push[i][1] += ((ca[1] - cb[1]) / d) * step;
            moved = true;
        };
        symbols.forEach((s, i) => {
            if (s.fixed) return;
            shapes[i].forEach((a) => {
                blockers[i].forEach((b) => repel(i, a, b, 0.6));
                symbols.forEach((t, j) => { if (j !== i) shapes[j].forEach((b) => repel(i, a, b, t.fixed ? 0.6 : 0.5)); });
            });
        });
        if (!moved) break;
        units.forEach((unit) => {
            const dx = unit.length > 1 ? (push[unit[0]][0] - push[unit[1]][0]) / 2 : push[unit[0]][0];
            const dy = unit.reduce((s, i) => s + push[i][1], 0) / unit.length;
            move(unit, pos[unit[0]].dx + dx, pos[unit[0]].dy + dy);
        });
    }

    // 2. Where that leaves a conflict, search the neighbourhood of the true place.
    const penalty = (i) => {
        const mine = at(i);
        const d = Math.hypot(pos[i].dx, pos[i].dy);
        let cost = 0;
        const hit = (gap, need, weight) => { if (gap < need - 1e-6) cost += weight + (need - gap) * 10; };
        mine.forEach((a) => {
            blockers[i].forEach((b) => hit(shapeGap(a, b), CLEARANCE, 2000));
            avoid.forEach((b) => { if (shapeGap(a, b) < 0) cost += b.cost; });
            const box = isCircle(a) ? { x0: a.x - a.r, x1: a.x + a.r, y0: a.y - a.r, y1: a.y + a.r } : a;
            if (box.x0 < bounds.x0 || box.x1 > bounds.x1 || box.y0 < bounds.y0) cost += 5000;
            if (box.y1 > floor) cost += (box.y1 - floor) * 3;
        });
        if (d > symbols[i].reach) {
            // Mark and link of a symbol beside its place must be visible.
            mine.forEach((a) => hit(shapeGap(a, place(i)), LINK_MIN, 600));
            const to = [symbols[i].x + pos[i].dx, symbols[i].y + pos[i].dy];
            blockers[i].forEach((b) => {
                hit(shapeGap(b, place(i)), 0, 300);
                if (segmentHits([symbols[i].x, symbols[i].y], to, b, 1)) cost += 1500;
            });
        }
        symbols.forEach((t, j) => {
            if (j === i) return;
            const other = at(j);
            mine.forEach((a) => other.forEach((b) => hit(shapeGap(a, b), CLEARANCE, 2000)));
            mine.forEach((a) => hit(shapeGap(a, place(j)), linked(j) ? CLEARANCE : 0, linked(j) ? 1500 : 150));
            if (d > symbols[i].reach) {
                other.forEach((b) => {
                    hit(shapeGap(b, place(i)), CLEARANCE, 1500);
                    if (segmentHits([symbols[i].x, symbols[i].y], [symbols[i].x + pos[i].dx, symbols[i].y + pos[i].dy], b, 1)) cost += 1500;
                });
            }
            if (linked(j)) {
                const from = [t.x, t.y];
                const to = [t.x + pos[j].dx, t.y + pos[j].dy];
                mine.forEach((a) => { if (segmentHits(from, to, a, 1)) cost += 1500; });
            }
        });
        return cost;
    };
    const candidates = [];
    for (let gx = -60; gx <= 60; gx++) {
        for (let gy = -60; gy <= 60; gy++) {
            const d = Math.hypot(gx, gy) * 4;
            // Fine near the place, coarser farther away.
            if (d <= 240 && (d <= 48 || (gx % 2 === 0 && gy % 2 === 0)) && (d <= 120 || (gx % 4 === 0 && gy % 4 === 0))) candidates.push([gx * 4, gy * 4, d]);
        }
    }
    candidates.sort((a, b) => a[2] - b[2] || a[1] - b[1] || a[0] - b[0]);
    const unitCost = (unit) => unit.reduce((s, i) => s + penalty(i), 0);
    for (let pass = 0; pass < 8; pass++) {
        let changed = false;
        units.forEach((unit) => {
            const start = { ...pos[unit[0]] };
            const now = unitCost(unit);
            if (now < 1e-6) return;
            let best = { dx: start.dx, dy: start.dy, cost: now + Math.hypot(start.dx, start.dy) * unit.length };
            for (const [dx, dy, d] of candidates) {
                if (d * unit.length >= best.cost - 1e-6) break;
                move(unit, dx, dy);
                const cost = unitCost(unit) + d * unit.length;
                if (cost < best.cost - 1e-6) best = { dx, dy, cost };
            }
            move(unit, best.dx, best.dy);
            if (best.dx !== start.dx || best.dy !== start.dy) changed = true;
        });
        if (!changed) break;
    }
    return pos.map((p, i) => ({ dx: p.dx, dy: p.dy, linked: linked(i) }));
}

// ---- names beside knobs, sliders, trims and marks ------------------------------------------------

// First candidate box free of all shapes and, if there is one, of the drawing's lines too; null when
// every candidate touches a shape. candidates: [{ x0, y0, x1, y1, ... }], lines: [[p, q], ...].
export function firstFree(candidates, shapes, lines = []) {
    const free = candidates.filter((c) => shapes.every((s) => shapeGap(c, s) >= 1));
    let best = null;
    for (const c of free) {
        const hits = lines.filter(([p, q]) => segmentHits(p, q, c, 1)).length;
        if (!best || hits < best.hits) best = { c, hits };
        if (!hits) break;
    }
    return best && best.c;
}

// ---- callout columns and leader lines --------------------------------------------------------------

function pathHits(points, shapes, margin) {
    let hits = 0;
    for (let i = 0; i + 1 < points.length; i++) {
        for (const s of shapes) if (segmentHits(points[i], points[i + 1], s, margin)) hits++;
    }
    return hits;
}

function pathsCross(a, b) {
    for (let i = 0; i + 1 < a.length; i++) {
        for (let j = 0; j + 1 < b.length; j++) if (segmentsCross(a[i], a[i + 1], b[j], b[j + 1])) return true;
    }
    return false;
}

// Sum of all turns of a path in radians.
function pathTurn(p) {
    let sum = 0;
    for (let i = 2; i < p.length; i++) {
        const turn = Math.abs(Math.atan2(p[i][1] - p[i - 1][1], p[i][0] - p[i - 1][0]) - Math.atan2(p[i - 1][1] - p[i - 2][1], p[i - 1][0] - p[i - 2][0]));
        sum += Math.min(turn, 2 * Math.PI - turn);
    }
    return sum;
}

// Length plus a price for every turn: a calm line is worth a detour of BEND_PRICE per radian.
const BEND_PRICE = 100;
const CALM_TURN = 1.2;
const TWO_BEND_TRIES = 200;   // last bends tried together with one in the gutter
function pathCost(p) {
    let cost = 10 * Math.max(0, p.length - 2) + BEND_PRICE * pathTurn(p);
    for (let i = 1; i < p.length; i++) cost += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    return cost;
}

// A line closer to a name than this strikes it out at a glance, even without touching it.
export const NAME_ROOM = 9;
const NAME_PRICE = 150;
const WISH_REACH = 120;   // how far a callout may move off the height of its symbol for that
const nameHits = (p, shapes) => pathHits(p, shapes.filter((s) => s.text), NAME_ROOM);

// Leader from a callout to a target that keeps clear of the shapes and of the other leaders:
// straight, else with one bend, else with a second one in the gutter beside the column. The
// cheapest free way wins, one past a name (shapes with text) only if it saves much; with no free way the straight line stays (the checks report it). No bend
// above minY. known: object kept per target, its bends do not depend on where the line starts. level: try bends
// at the height of the callout too.
function route(from, target, shapes, others, gutterX, minY, known, level) {
    const free = (a, b) => !pathHits([a, b], shapes, CLEARANCE);
    const crossed = (p) => others.some((o) => pathsCross(p, o));
    const straight = [from, target];
    let best = null;
    // open: the part of the path that is not known to be free yet.
    const consider = (p, open) => {
        let cost = pathCost(p);
        if (best && cost >= best.cost) return;
        if (open && !free(...open)) return;
        const near = nameHits(p, shapes);
        const cross = crossed(p);
        cost += NAME_PRICE * near + (cross ? 500 : 0);
        if (!best || cost < best.cost) best = { p, cost, poor: cross || near > 0 };
    };
    consider(straight, straight);
    if (best && !best.poor) return straight;
    if (!known.bends) {
        known.bends = [];
        const dir = target[0] > from[0] ? 1 : -1;
        for (let x = gutterX; (target[0] + dir * 60 - x) * dir >= 0; x += dir * 12) {
            for (let y = target[1] - 264; y <= target[1] + 264; y += 12) {
                if (y >= minY && free([x, y], target)) known.bends.push([x, y]);
            }
        }
    }
    known.bends.forEach((bend) => consider([from, bend, target], [from, bend]));
    if (level) {
        const dir = target[0] > from[0] ? 1 : -1;
        for (let x = gutterX; (target[0] - x) * dir >= 0; x += dir * 12) {
            if (free([x, from[1]], target)) consider([from, [x, from[1]], target], [from, [x, from[1]]]);
        }
    }
    if (best && !best.poor) return best.p;
    const direct = (bend) => pathCost([from, bend, target]);
    const likely = known.bends.map((bend) => [bend, direct(bend)]).sort((a, b) => a[1] - b[1]).slice(0, TWO_BEND_TRIES).map(([bend]) => bend);
    for (let gy = from[1] - 360; gy <= from[1] + 360; gy += 24) {
        const gutter = [gutterX, gy];
        if (gy >= minY && free(from, gutter)) likely.forEach((bend) => consider([from, gutter, bend, target], [gutter, bend]));
    }
    return best ? best.p : straight;
}

// boxes: [{ side, h, ex, ey, shapes }] (ex, ey = middle of the symbol). Sets x, y and path (points
// of the leader from the box to the symbol) of each. obstacles: shapes no leader may touch, with
// owner = name of the box they belong to and text: true for names. column: { left, right } x of the boxes, width.
export function placeCallouts(boxes, { obstacles, columns, width, gap, top, bottom }) {
    const paths = [];
    const shapesFor = (b) => obstacles.filter((s) => s.owner !== b.sw);
    ['left', 'right'].forEach((side) => {
        const own = boxes.filter((b) => b.side === side);
        if (!own.length) return;
        const edge = side === 'left' ? columns.left + width : columns.right;
        const wish = new Map(own.map((b) => [b, b.ey]));
        const stack = (order) => {
            const total = order.reduce((s, b) => s + b.h, 0) + gap * (order.length - 1);
            const ys = spread(order.map((b) => wish.get(b) - b.h / 2), order.slice(0, -1).map((b) => b.h + gap));
            let before = 0;
            return order.map((b, i) => {
                const max = bottom - (total - before);
                const y = Math.max(top + before, Math.min(ys[i], max));
                before += b.h + gap;
                return y;
            });
        };
        const price = (order) => {
            const ys = stack(order);
            const lines = order.map((b, i) => [[edge, ys[i] + b.h / 2], [b.ex, b.ey]]);
            let cost = 0;
            lines.forEach((l, i) => {
                cost += pathCost(l) + 400 * pathHits(l, shapesFor(order[i]), CLEARANCE);
                lines.slice(i + 1).forEach((m) => { if (pathsCross(l, m)) cost += 1000; });
            });
            return cost;
        };
        let order = own.slice().sort((a, b) => a.ey - b.ey || (side === 'left' ? a.ex - b.ex : b.ex - a.ex));
        let cost = price(order);
        for (let pass = 0, better = true; better && pass < 12; pass++) {
            better = false;
            for (let i = 0; i < order.length; i++) {
                for (let j = i + 1; j < order.length; j++) {
                    const next = order.slice();
                    [next[i], next[j]] = [next[j], next[i]];
                    const c = price(next);
                    if (c < cost - 1e-6) { order = next; cost = c; better = true; }
                }
            }
        }
        const known = new Map(own.map((b) => [b, {}]));
        // Free straight lines first, the ones that need a bend go around them.
        const routed = (list) => {
            const ys = stack(list);
            const line = (b) => [[edge, ys[list.indexOf(b)] + b.h / 2], [b.ex, b.ey]];
            const blocked = new Map(list.map((b) => [b, pathHits(line(b), shapesFor(b), CLEARANCE) > 0]));
            const done = [];
            const own = new Map();
            let total = 0;
            list.slice().sort((a, b) => blocked.get(a) - blocked.get(b)).forEach((b) => {
                const path = route(...line(b), shapesFor(b), done.concat(paths), edge + (side === 'left' ? 18 : -18), top, known.get(b), wish.get(b) !== b.ey);
                total += pathCost(path) + 2000 * pathHits(path, shapesFor(b), CLEARANCE) + NAME_PRICE * nameHits(path, shapesFor(b))
                    + 1000 * done.concat(paths).filter((o) => pathsCross(path, o)).length;
                done.push(path);
                own.set(b, path);
            });
            return { list, ys, own, done, total, blocked };
        };
        let best = routed(order);
        // A callout whose line had to bend or crosses another one may be better off elsewhere in the column.
        const crossing = (b) => best.done.concat(paths).some((p) => p !== best.own.get(b) && pathsCross(p, best.own.get(b)));
        order.filter((b) => best.blocked.get(b) || crossing(b)).forEach((b) => {
            const rest = best.list.filter((o) => o !== b);
            for (let i = 0; i <= rest.length; i++) {
                const next = routed([...rest.slice(0, i), b, ...rest.slice(i)]);
                if (next.total < best.total - 1) best = next;
            }
        });
        // One whose line runs close past a name or zigzags may stand higher or lower than its symbol.
        order.filter((b) => nameHits(best.own.get(b), shapesFor(b)) || pathTurn(best.own.get(b)) > CALM_TURN).forEach((b) => {
            let wanted = b.ey;
            for (let d = -WISH_REACH; d <= WISH_REACH; d += 6) {
                wish.set(b, b.ey + d);
                const next = routed(best.list);
                if (next.total < best.total - 1) { best = next; wanted = b.ey + d; }
            }
            wish.set(b, wanted);
        });
        best.list.forEach((b, i) => {
            b.x = side === 'left' ? columns.left : columns.right;
            b.y = best.ys[i];
            b.path = best.own.get(b);
        });
        const sidePaths = best.done;
        paths.push(...sidePaths);
    });
    return boxes;
}
