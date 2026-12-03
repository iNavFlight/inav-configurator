#!/usr/bin/env node
/**
 * Motor directions of the 3D models (js/vehicle3dModel.js) against the
 * configurator's own motor order graphics, resources/motor_order/<image>.svg:
 * every motor circle there carries an arrow head on the circle whose two wings
 * point back along the direction of travel. The model's motor at the same
 * place must turn the same way; <image>_reverse.svg is checked against
 * describePreset(preset, { reversed: true }).
 *
 * Motors with yaw weight 0 have no direction in the mixer: the model marks them
 * "direction irrelevant"; the SVG's direction for them is reported as a
 * diagnostic only.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { makeHarness } from './helpers/harness.mjs';
import { describePreset } from '../js/vehicle3dModel.js';

const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'vehicle-3d-motor-order-svg.test.mjs', 'vehicle3d-svg-');
const fileUrl = (rel) => pathToFileURL(join(repoRoot, rel)).href;
const motorMixRuleUrl = rewriteAndWrite('js/motorMixRule.js', [
    [/from '\.\/helpers'/, `from '${fileUrl('js/helpers.js')}'`, 'helpers import'],
], 'motorMixRule');
const modelUrl = rewriteAndWrite('js/model.js', [
    [/from '\.\/motorMixRule'/, `from '${motorMixRuleUrl}'`, 'motorMixRule import'],
    [/from '\.\/servoMixRule'/, `from '${fileUrl('js/servoMixRule.js')}'`, 'servoMixRule import'],
], 'model');
const { mixer } = await import(modelUrl);
const allPresets = mixer.getLegacyList().concat(mixer.getList().filter((p) => !p.legacy));

// ---------------------------------------------------------------- SVG reading

// Subpaths of an SVG path as lists of segment end points (M L H V C S Q T Z, absolute and relative)
function subpaths(d) {
    const tokens = d.match(/[MmLlHhVvCcSsQqTtZz]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) || [];
    const out = [];
    let cur = null, x = 0, y = 0, sx = 0, sy = 0, cmd = null, i = 0;
    const num = () => +tokens[i++];
    while (i < tokens.length) {
        if (/^[A-Za-z]$/.test(tokens[i])) cmd = tokens[i++];
        const rel = cmd === cmd.toLowerCase(), c = cmd.toUpperCase();
        const to = (a, b) => { x = rel ? x + a : a; y = rel ? y + b : b; };
        if (c === 'Z') { x = sx; y = sy; continue; }
        if (c === 'M') { to(num(), num()); sx = x; sy = y; cur = [[x, y]]; out.push(cur); cmd = rel ? 'l' : 'L'; continue; }
        if (c === 'L' || c === 'T') to(num(), num());
        else if (c === 'H') x = rel ? x + num() : num();
        else if (c === 'V') y = rel ? y + num() : num();
        else if (c === 'C') { num(); num(); num(); num(); to(num(), num()); }
        else if (c === 'S' || c === 'Q') { num(); num(); to(num(), num()); }
        else throw new Error(`unsupported path command ${cmd}`);
        cur.push([x, y]);
    }
    return out;
}

/*
 * Motor circles with arrow: { cx, cy, r, tipOffCircle, spin }. A circle path is a
 * closed subpath, followed by two strokes that start at the arrow tip and end at
 * the wings. Direction of travel = tip - mean(wings); with y pointing down
 * (= aft) a positive cross product (tip - centre) x travel is clockwise on screen,
 * which is clockwise seen from above.
 */
function motorArrows(svg) {
    const res = [];
    for (const m of svg.matchAll(/<path\b[^>]*>/gs)) {
        const d = (m[0].match(/\sd="([^"]*)"/) || [])[1];
        if (!d || !/stroke-width:3(px)?[;"]/.test(m[0])) continue;
        const sp = subpaths(d);
        if (sp.length < 3 || sp[0].length < 4) continue;
        const xs = sp[0].map((p) => p[0]), ys = sp[0].map((p) => p[1]);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        const r = (Math.max(...xs) - Math.min(...xs)) / 2;
        const tip = sp[1][0];
        if (Math.hypot(tip[0] - sp[2][0][0], tip[1] - sp[2][0][1]) > 0.01) continue;
        const w1 = sp[1][sp[1].length - 1], w2 = sp[2][sp[2].length - 1];
        const travel = [tip[0] - (w1[0] + w2[0]) / 2, tip[1] - (w1[1] + w2[1]) / 2];
        const rad = [tip[0] - cx, tip[1] - cy];
        res.push({ cx, cy, r, tipOffCircle: Math.abs(Math.hypot(rad[0], rad[1]) - r),
            spin: rad[0] * travel[1] - rad[1] * travel[0] > 0 ? 'cw' : 'ccw' });
    }
    return res;
}

/*
 * Pair model motors with SVG circles by direction from the frame centre (the
 * drawings are not to scale). Coaxial motors share a place; in the SVG the top
 * motor is the circle nearer the centre (M1 of the Y6 inside M4).
 */
function pair(motors, circles) {
    const angleDiff = (a, b) => Math.abs(((a - b + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
    const groupBy = (list, angle) => {
        const groups = [];
        list.forEach((item) => {
            const g = groups.find((x) => angleDiff(x.angle, angle(item)) < 0.05);
            if (g) g.items.push(item); else groups.push({ angle: angle(item), items: [item] });
        });
        return groups;
    };
    const mg = groupBy(motors, (m) => Math.atan2(m.rotor.origin[0], m.rotor.origin[2]));
    const cg = groupBy(circles, (c) => Math.atan2(c.cx - 100, c.cy - 100));
    const used = new Set();
    const pairs = [];
    for (const g of mg) {
        let best = null;
        cg.forEach((c, k) => {
            if (used.has(k) || c.items.length !== g.items.length) return;
            const diff = angleDiff(c.angle, g.angle);
            if (!best || diff < best.diff) best = { k, diff };
        });
        assert.ok(best && best.diff < 0.5, `no SVG circle near motor ${g.items.map((m) => m.motor)}`);
        used.add(best.k);
        const ms = [...g.items].sort((a, b) => b.rotor.origin[1] - a.rotor.origin[1]); // top first
        const cs = [...cg[best.k].items].sort((a, b) => Math.hypot(a.cx - 100, a.cy - 100) - Math.hypot(b.cx - 100, b.cy - 100));
        ms.forEach((m, i) => pairs.push({ motor: m, circle: cs[i] }));
    }
    return pairs;
}

// ---------------------------------------------------------------- tests

const svgPath = (image) => join(repoRoot, 'resources/motor_order', `${image}.svg`);
const withArrows = allPresets.filter((p) => p.image && existsSync(svgPath(p.image)) && motorArrows(readFileSync(svgPath(p.image), 'utf8')).length);

describe('vehicle 3D model: motor directions against resources/motor_order/*.svg', () => {
    test('the presets with an arrow graphic are found', () => {
        assert.deepEqual(withArrows.map((p) => p.image).sort(),
            ['atail_quad', 'bicopter', 'hex_p', 'hex_x', 'octo_flat_p', 'octo_flat_x', 'octo_x8', 'quad_p', 'quad_x', 'tri',
                'vtail_quad', 'y4', 'y6']);
    });

    for (const p of withArrows) {
        for (const reversed of [false, true]) {
            const image = reversed ? `${p.image}_reverse` : p.image;
            test(`${p.name}: ${image}.svg`, (t) => {
                const circles = motorArrows(readFileSync(svgPath(image), 'utf8'));
                const motors = describePreset(p, { reversed }).parts.filter((x) => x.role === 'motor');
                assert.equal(circles.length, motors.length, 'one arrow per motor');
                circles.forEach((c) => assert.ok(c.tipOffCircle < 0.5, `arrow tip on the circle (${c.tipOffCircle})`));
                for (const { motor, circle } of pair(motors, circles)) {
                    const rule = p.motorMixer[motor.motor - 1];
                    if (rule && rule.getYaw() === 0) {
                        assert.equal(motor.spin, null, `M${motor.motor}: no direction from the mixer`);
                        assert.equal(motor.spinIrrelevant, true, `M${motor.motor}: marked irrelevant`);
                        t.diagnostic(`M${motor.motor}: yaw weight 0, ${image}.svg shows ${circle.spin}`);
                    } else {
                        assert.equal(motor.spin, circle.spin, `M${motor.motor} at (${circle.cx}, ${circle.cy})`);
                    }
                }
            });
        }
    }
});
