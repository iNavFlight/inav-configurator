#!/usr/bin/env node
/**
 * Drawings of the transmitters (js/radioSetup/drawings): every file of the index, generically.
 *   - data: format, every control of radios.js present, places on the body;
 *   - finished markup, read back without the drawing code (tests/helpers/avatarAudit.mjs): symbols,
 *     dots, names, marks, leader lines and callouts apart, no text but element names;
 *   - the checks themselves: each must report a fault put in by hand;
 *   - rows without a template: avatar is only shown; rows without a drawing: no avatar;
 *   - the layout with a made-up radio of 12 switches and 6 function buttons.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { RADIOS, ETHOS_RADIOS, radioById, TEMPLATES } from '../js/radioSetup/index.js';
import { RADIO_DRAWINGS, radioDrawing } from '../js/radioSetup/drawings/index.js';
import { buildAvatarModel, buildRadioAvatarModel, avatarLiveState } from '../js/radioAvatar.js';
import { renderAvatarSvg, avatarGeometry, SHAPE_ROLES } from '../js/radioAvatarSvg.js';
import { spread, spreadButtons, shapeGap, segmentHits } from '../js/radioAvatarLayout.js';
import { buildWizardView } from '../js/radioWizardPanel.js';
import { auditDrawing, auditSvg, svgTexts, outside, pathPoints } from './helpers/avatarAudit.mjs';
import { auditAvatar, TEXTS } from './helpers/avatarCheck.mjs';
import { stressDrawing, STRESS_ID } from './helpers/avatarStress.mjs';

const DIR = new URL('../js/radioSetup/drawings/', import.meta.url);
const fileOf = (id) => `${id.replace(/\+/g, '_')}.js`;
const count = (text, needle) => text.split(needle).length - 1;
const has = (findings, pattern) => assert.ok(findings.some((f) => pattern.test(f)), `${pattern} not in ${JSON.stringify(findings)}`);

// Every row of the Transmitter dropdown: the EdgeTX rows, then the Ethos rows (shown as work in progress)
const ROWS = RADIOS.concat(ETHOS_RADIOS);
// index.js draws these on the housing of another row
const SHARED = ['nv14', 'x9lites', 'tprov2', 't15h7', 'x20proaw'];
const FILES = ROWS.filter((r) => !r.variantOf && !SHARED.includes(r.id));

describe('index of the drawings', () => {
    test('one entry per row of the dropdown, one file per housing', () => {
        assert.deepEqual(Object.keys(RADIO_DRAWINGS), ROWS.map((r) => r.id));
        // a row that is another one with other switches fitted (radios.js variantOf) has that one's drawing
        assert.deepEqual(readdirSync(DIR).sort(), FILES.map((r) => fileOf(r.id)).concat('index.js').sort());
        // Each entry is its own file, not a neighbour's.
        const index = readFileSync(new URL('index.js', DIR), 'utf8');
        FILES.forEach((r) => {
            const name = `r_${r.id.replace(/\+/g, '_')}`;
            assert.ok(index.includes(`import ${name} from './${fileOf(r.id)}';`), r.id);
            assert.match(index, new RegExp(`'?${r.id.replace(/\+/g, '\\+')}'?: ${name},`), r.id);
        });
        const drawn = Object.values(RADIO_DRAWINGS).filter(Boolean);
        assert.equal(new Set(drawn).size, drawn.length);
    });

    test('the four templates rows are drawn; unknown rows have no drawing', () => {
        ['horus', 'tx16s', 'gx12', 'pocket'].forEach((id) => assert.ok(radioDrawing(id), id));
        [undefined, null, '', 'nope', 'toString', '__proto__'].forEach((id) => assert.equal(radioDrawing(id), null));
    });

    test('files are data only: no import, no code, no markup', () => {
        FILES.forEach((r) => {
            const text = readFileSync(new URL(fileOf(r.id), DIR), 'utf8');
            assert.doesNotMatch(text, /\bimport\b|=>|\bfunction\b|\brequire\b|data:|<svg|<path/, r.id);
            assert.equal(count(text, 'export '), 1, r.id);
        });
    });
});

describe('every drawing', () => {
    ROWS.filter((r) => RADIO_DRAWINGS[r.id]).forEach((row) => {
        test(`${row.id}: data complete, nothing overlaps, no text but element names`, () => {
            assert.deepEqual(auditAvatar(row).findings, []);
        });
    });

    RADIOS.filter((r) => r.template && RADIO_DRAWINGS[r.id]).forEach((row) => {
        test(`${row.id}: nothing overlaps in any stage, editable or read-only`, () => {
            ['none', 'proving', 'mission'].forEach((stage) => [false, true].forEach((readOnly) => {
                const model = buildAvatarModel(buildWizardView({ transmitter: row.template, stage }), { radio: row.id, readOnly });
                assert.deepEqual(model.unplaced, []);
                ['front', 'top'].forEach((face) => assert.deepEqual(auditSvg(renderAvatarSvg(model, face, TEXTS)), [], `${stage} ${face}`));
            }));
        });
    });
});

test('GX12: the layout of the template has the places of the drawing', () => {
    const drawing = radioDrawing('gx12');
    const { aspect, elements } = TEMPLATES.gx12.layout;
    assert.equal(aspect, 0.813);
    const names = { S1: 'SL1', S2: 'SL2' };
    const close = (a, b, what) => assert.ok(Math.abs(a - b) < 0.001, `${what}: ${a} != ${b}`);
    Object.entries(elements).filter(([name]) => name !== 'GR1').forEach(([name, e]) => {
        const c = drawing.controls[names[name] || name] || drawing.front.trims.find((t) => t.name === name);
        close(e.x, c.x / 100, `${name} x`);
        close(e.y, c.y / (e.face === 'top' ? 35 : 81.3), `${name} y`);
    });
    elements.GR1.points.forEach(([x, y], i) => {
        close(x, drawing.controls[`SW${i + 1}`].x / 100, `GR1 ${i + 1} x`);
        close(y, drawing.controls[`SW${i + 1}`].y / 81.3, `GR1 ${i + 1} y`);
    });
});

describe('rows without a template', () => {
    const row = radioById(STRESS_ID);
    const model = buildRadioAvatarModel(STRESS_ID, stressDrawing());

    test('avatar is only shown: nothing used, nothing to click, no live state', () => {
        assert.equal(row.template, null);
        assert.equal(model.transmitter, null);
        const switches = model.elements.filter((e) => e.kind === 'switch');
        assert.deepEqual(switches.map((e) => e.name), ['SA', 'SB', 'SC', 'SD', 'SE', 'SF', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SW1-SW6']);
        assert.deepEqual(switches.map((e) => e.type).slice(0, 8), ['2pos', '2pos', '3pos', '3pos', '2pos', '2pos', 'momentary', 'momentary']);
        const svg = renderAvatarSvg(model, 'front', TEXTS) + renderAvatarSvg(model, 'top', TEXTS);
        assert.equal(count(svg, 'editable'), 0);
        assert.equal(count(svg, ' used'), 0);
        assert.equal(count(svg, 'no channel'), 0);
        assert.equal(count(svg, 'class="radio-avatar-callout '), 13);
        assert.equal(count(svg, 'tabindex'), 0);
        assert.deepEqual(avatarLiveState(model, { channels: new Array(16).fill(1500), activeChannels: 16 }), {});
    });

    test('row without a drawing or unknown row: no avatar', () => {
        assert.equal(buildRadioAvatarModel(STRESS_ID, null), null);
        assert.equal(buildRadioAvatarModel('nope'), null);
        assert.equal(buildRadioAvatarModel(undefined), null);
        assert.equal(auditAvatar(row, { drawing: null }), null);
    });

    test('unknown places are named below the front view, not drawn', () => {
        const drawing = stressDrawing();
        drawing.controls.SK = { basis: 'unknown' };
        drawing.controls.SW3 = { basis: 'unknown' };
        const result = auditAvatar(row, { drawing });
        assert.deepEqual(result.findings, []);
        assert.deepEqual(result.unknown, ['SK', 'SW1-SW6']);
        assert.match(result.svg.front, /place on the radio unknown: SK, SW1-SW6</);
        assert.equal(count(result.svg.front, 'data-sw="SK"'), 0);
    });

    test('function buttons far apart are two blocks with their own numbers', () => {
        const drawing = stressDrawing();
        ['SW1', 'SW2', 'SW3'].forEach((name, i) => Object.assign(drawing.controls[name], { x: 6 + i, y: 70 + 6 * i }));
        ['SW4', 'SW5', 'SW6'].forEach((name, i) => Object.assign(drawing.controls[name], { x: 94 - i, y: 70 + 6 * i }));
        const split = buildRadioAvatarModel(STRESS_ID, drawing);
        const blocks = split.elements.filter((e) => e.type === 'buttons');
        assert.deepEqual(blocks.map((e) => [e.name, e.place.side, e.positions.map((p) => p.label).join('')]), [['SW1-SW3', 'left', '123'], ['SW4-SW6', 'right', '456']]);
        assert.deepEqual(auditAvatar(row, { drawing }).findings, []);
    });
});

describe('layout of a full radio (12 switches, 6 function buttons, 6 analog elements)', () => {
    test('switches closer together than their symbols: nothing overlaps, places stay covered', () => {
        const result = auditAvatar(radioById(STRESS_ID), { drawing: stressDrawing() });
        assert.deepEqual(result.findings, []);
        assert.deepEqual(result.moved, []);
    });

    test('switches 4 to 6 units apart: symbols beside their place, with a mark and a link', () => {
        const drawing = stressDrawing();
        const places = { SA: [5, 20], SC: [9, 18], SK: [13, 20], SE: [8, 18], SG: [9, 12], SI: [9, 24] };
        const twin = { SA: 'SB', SC: 'SD', SK: 'SL', SE: 'SF', SG: 'SH', SI: 'SJ' };
        Object.entries(places).forEach(([name, [x, y]]) => {
            Object.assign(drawing.controls[name], { x, y });
            Object.assign(drawing.controls[twin[name]], { x: 100 - x, y });
            delete drawing.controls[name].on;
            delete drawing.controls[twin[name]].on;
        });
        const result = auditAvatar(radioById(STRESS_ID), { drawing });
        assert.deepEqual(result.findings, []);
        assert.ok(result.moved.includes('SA') && result.moved.includes('SB'), String(result.moved));
        assert.equal(count(result.svg.front + result.svg.top, 'class="radio-avatar-place free"'), result.moved.length);
        // The mark stands on the true place: SA 5 | 20 -> 300 + 35, antenna 20 units: 20 + 140 + 140.
        assert.match(result.svg.front, /class="radio-avatar-place free" data-el="SA"><line x1="335" y1="300"[^>]*\/><circle cx="335" cy="300" r="5"\/>/);
        const { symbols } = avatarGeometry(buildRadioAvatarModel(STRESS_ID, drawing), 'front');
        ['SA', 'SC', 'SK'].forEach((name) => {
            assert.ok(Math.abs(symbols[name].x + symbols[twin[name]].x - 1300) < 0.5, `${name} and ${twin[name]} mirrored`);
        });
    });

    test('a switch pressed on a trim lies on that trim, which is drawn under it', () => {
        const drawing = stressDrawing();
        drawing.front.trims.forEach((t) => { delete t.name; });
        drawing.front.trims.push({ x: 42, y: 24, orient: 'pad' }, { x: 58, y: 24, orient: 'pad' });
        Object.assign(drawing.controls.SG, { face: 'front', x: 42, y: 24, on: 'trim' });
        Object.assign(drawing.controls.SH, { face: 'front', x: 58, y: 24, on: 'trim' });
        const result = auditAvatar(radioById(STRESS_ID), { drawing });
        assert.deepEqual(result.findings, []);
        const { symbols } = avatarGeometry(buildRadioAvatarModel(STRESS_ID, drawing), 'front');
        assert.deepEqual([symbols.SG.x, symbols.SG.y, symbols.SG.linked], [594, 328, false]);       // 300 + 42 * 7, 160 + 24 * 7
        assert.equal(count(result.svg.front, 'data-under="SG"'), 1);
        assert.ok(result.svg.front.indexOf('data-under="SG"') < result.svg.front.indexOf('radio-avatar-switch free" data-sw="SG"'));
        // Any other overlap with that trim is still reported, and so is this one without the mark.
        has(auditSvg(result.svg.front.replace(' data-under="SG"', '')), /analog trim #\d+ analog over SG symbol/);
        delete drawing.controls.SG.on;
        assert.notDeepEqual(avatarGeometry(buildRadioAvatarModel(STRESS_ID, drawing), 'front').symbols.SG.x, 594);
    });

    test('name of an element only assumed: the "not verified" mark of the avatar, on switch, button, block, knob and wheel', () => {
        const drawing = stressDrawing();
        ['SC', 'SE', 'SW2', 'P1', 'SL1'].forEach((name) => { drawing.controls[name].verified = false; });
        const result = auditAvatar(radioById(STRESS_ID), { drawing });
        assert.deepEqual(result.findings, []);
        const both = result.svg.front + result.svg.top;
        assert.equal(count(both, 'radio-avatar-unverified-ring'), 5);
        assert.equal(count(both, '>?</text>'), 5);
        assert.equal(count(both, '(not verified)'), 0);         // the callouts name no doubt in words
        assert.match(both, /<g class="radio-avatar-el unverified" data-el="S1"><circle class="radio-avatar-unverified-ring" cx="594" cy="244" r="25"\/>/);   // 3 * 7 + 4
        assert.equal(count(both, '<title></title>'), 0);
        assert.equal(count(renderAvatarSvg(buildRadioAvatarModel(STRESS_ID, stressDrawing()), 'front', TEXTS), 'unverified'), 0);
        // With a template the drawing decides where it says something.
        const pocket = structuredClone(radioDrawing('pocket'));
        pocket.controls.SB.verified = false;
        const m = buildAvatarModel(buildWizardView({ transmitter: 'pocket', stage: 'mission' }), { drawing: pocket });
        assert.deepEqual(m.elements.filter((e) => e.unverified).map((e) => e.name), ['SB']);
    });

    test('screen above the housing, four switches on the rear edge, knobs on the sides', () => {
        const drawing = stressDrawing();
        drawing.front.details[0].rect = [27, -24, 46, 34, 1];
        drawing.front.behind = [];
        ['P1', 'P2'].forEach((name, i) => Object.assign(drawing.controls[name], { x: i ? 101 : -1, y: 45, on: 'side' }));
        Object.assign(drawing.controls.SG, { x: 22, y: 34, on: 'rear' });
        Object.assign(drawing.controls.SH, { x: 78, y: 34, on: 'rear' });
        const result = auditAvatar(radioById(STRESS_ID), { drawing });
        assert.deepEqual(result.findings, []);
        // Canvas starts 20 above the screen: upper edge of the housing at 20 + 24 * 7.
        assert.equal(avatarGeometry(buildRadioAvatarModel(STRESS_ID, drawing), 'front').map.y(0), 188);
        const top = avatarGeometry(buildRadioAvatarModel(STRESS_ID, drawing), 'top');
        // Rear edge 10 + 34 + 4 below the upper end of the canvas, the symbols stand right on it.
        ['SG', 'SH', 'SI', 'SJ'].forEach((name) => {
            assert.equal(top.symbols[name].linked, false);
            assert.ok(Math.abs(top.symbols[name].y - 48) < 0.01, `${name} ${top.symbols[name].y}`);
        });
        drawing.front.details[0].rect = [27, 85, 46, 20, 1];     // below the housing it is a fault
        has(auditDrawing(radioById(STRESS_ID), drawing), /screen reaches/);
    });

    test('a block of buttons right above a screen has its name in the middle above them, not on the screen', () => {
        const g = avatarGeometry(buildRadioAvatarModel('t15pro'), 'front');
        const name = g.labels.find((l) => l.text === 'SW1-SW6');
        // Middle of the six buttons x 50 -> 300 + 350; the upper row stands at y 47.2, half a button is 20.
        assert.equal(name.x, 650);
        assert.ok(name.baseline < g.map.y(47.2) - 20, `${name.baseline}`);
        // The frame of a screen counts as screen: V14, frame from x 32.4, y 48.8 to x 67.6.
        const v14 = avatarGeometry(buildRadioAvatarModel('v14'), 'front');
        const beside = v14.labels.find((l) => l.text === '6POS');
        assert.ok(beside.baseline < v14.map.y(48.8) || beside.x > v14.map.x(67.6), JSON.stringify(beside));
    });

    test('a leader that has to go around a gimbal stays calm: one bend, level from its callout', () => {
        ['bumblebee', 't20'].forEach((id) => {
            avatarGeometry(buildRadioAvatarModel(id), 'front').boxes.filter((b) => ['SG', 'SH'].includes(b.sw)).forEach((b) => {
                assert.equal(b.path.length, 3, `${id} ${b.sw}`);
                assert.ok(Math.abs(b.path[1][1] - b.path[0][1]) < 10, `${id} ${b.sw} ${JSON.stringify(b.path)}`);
            });
        });
    });

    test('shoulder view: a screen above the housing stands closed in front of the shoulder', () => {
        const g = avatarGeometry(buildRadioAvatarModel('t22'), 'top');
        const svg = renderAvatarSvg(buildRadioAvatarModel('t22'), 'top', TEXTS);
        const clip = Number(/<clipPath id="[^"]+"><rect x="[\d.]+" y="([\d.]+)"/.exec(svg)[1]);
        // Upper edge of the screen unit at y -24.2: 24.2 * 7 * cos 75 = 43.84 above the front edge, 4 for the line.
        assert.ok(Math.abs(g.tilt.edgeY - clip - 47.84) < 0.1, `${g.tilt.edgeY - clip}`);
        // Nothing above the housing: only the 4.
        const flat = renderAvatarSvg(buildRadioAvatarModel('t20'), 'top', TEXTS);
        const edge = avatarGeometry(buildRadioAvatarModel('t20'), 'top').tilt.edgeY;
        assert.ok(Math.abs(edge - Number(/<clipPath id="[^"]+"><rect x="[\d.]+" y="([\d.]+)"/.exec(flat)[1]) - 4) < 0.1);
    });

    test('no control on the shoulder: front view only', () => {
        const row = radioById('pocket');        // 5 switches, 1 pot
        const at = (x, y) => ({ face: 'front', x, y, basis: 'photo' });
        const drawing = { ...stressDrawing(), top: null, controls: { SA: at(12, 11), SB: at(24, 8), SC: at(76, 8), SD: at(88, 11), SE: at(50, 8), P1: at(50, 25) } };
        assert.deepEqual(buildRadioAvatarModel('pocket', drawing).faces, ['front']);
        assert.deepEqual(buildRadioAvatarModel('pocket').faces, ['front', 'top']);
        const result = auditAvatar(row, { drawing });
        assert.deepEqual(result.findings, []);
        assert.deepEqual(Object.keys(result.svg), ['front']);
        drawing.controls.SA = { face: 'top', x: 10, y: 10, basis: 'photo' };
        has(auditDrawing(row, drawing), /SA: face front/);
    });

    test('sym puts a symbol where the drawing says', () => {
        const drawing = stressDrawing();
        drawing.controls.SK.sym = [35, 24];
        const { symbols } = avatarGeometry(buildRadioAvatarModel(STRESS_ID, drawing), 'front');
        assert.deepEqual([symbols.SK.x, symbols.SK.y, symbols.SK.linked], [545, 328, true]);     // 300 + 245, 160 + 168
        // Above the housing the canvas grows: 10 + 34 + 4 to the middle of the symbol, 20 units below it y 0.
        drawing.controls.SK.sym = [35, -20];
        const raised = avatarGeometry(buildRadioAvatarModel(STRESS_ID, structuredClone(drawing)), 'front');
        assert.deepEqual([raised.symbols.SK.y, raised.map.y(0)], [48, 188]);
    });

    test('shapes: mirrored, turned; knobs, trims and wheels turned', () => {
        const drawing = stressDrawing();
        drawing.front.details = [{ role: 'key', circle: [10, 70, 2], mirror: true }, { role: 'key', rect: [10, 60, 8, 4, 0], rot: 90 }];
        const model = buildRadioAvatarModel(STRESS_ID, drawing);
        const front = renderAvatarSvg(model, 'front', TEXTS);
        // y 0 at 160: circle at 300 + 70 and 1000 - 70, 160 + 490.
        ['370', '930'].forEach((x) => assert.ok(front.includes(`<ellipse class="radio-avatar-shape radio-avatar-shape-key" cx="${x}" cy="650" rx="14" ry="14"/>`), x));
        // 8 x 4 around (14 | 62) turned by 90 degrees: x 12..16, y 58..66, its first edge now the right one.
        assert.match(front, /shape-key" d="M412,566 L412,622 /);
        assert.ok(front.includes('transform="rotate(15 580 412)"'));       // T3 at 40 | 36
        const top = renderAvatarSvg(model, 'top', TEXTS);
        const wheel = /data-el="S3" transform="rotate\(20 468 [\d.]+\)"><rect x="457.5" [^>]*width="21" [^>]*\/><path d="([^"]+)"/.exec(top);   // 24 units, 3 wide
        assert.equal(count(wheel[1], 'H478.5'), 3);                         // ribs across the long side
    });

    test('helpers: spread, button rows, distances', () => {
        assert.deepEqual(spread([0, 10, 100], [20, 20]), [-5, 15, 100]);         // the first two share the shift
        assert.deepEqual(spread([0, 30], [20]), [0, 30]);
        assert.deepEqual(spreadButtons([[0, 0], [30, 1], [60, 0]], 44, 20).map((p) => p[0]), [-14, 30, 74]);
        assert.deepEqual(spreadButtons([[0, 0], [0, 30]], 44, 20), [[0, -7], [0, 37]]);
        assert.deepEqual(spreadButtons([[0, 0], [50, 5]], 44, 20), [[0, 0], [50, 5]]);
        // Slanted row: put in line; a column: its own rows.
        assert.deepEqual(spreadButtons([[0, 0], [38, 12], [76, 24]], 44, 20), [[-6, 12], [38, 12], [82, 12]]);
        assert.equal(shapeGap({ x: 0, y: 0, r: 10 }, { x: 30, y: 40, r: 15 }), 25);
        assert.equal(shapeGap({ x: 0, y: 0, r: 10 }, { x0: 15, x1: 20, y0: -5, y1: 5 }), 5);
        assert.equal(shapeGap({ x0: 0, x1: 10, y0: 0, y1: 10 }, { x0: 8, x1: 20, y0: 5, y1: 20 }), -2);
        assert.equal(segmentHits([0, 0], [100, 0], { x: 50, y: 12, r: 10 }), false);
        assert.equal(segmentHits([0, 0], [100, 0], { x: 50, y: 12, r: 10 }, 3), true);
        assert.equal(segmentHits([0, 0], [100, 100], { x0: 60, x1: 80, y0: 0, y1: 50 }), false);
        assert.equal(segmentHits([0, 0], [100, 100], { x0: 60, x1: 80, y0: 0, y1: 70 }), true);
    });
});

describe('the checks report faults', () => {
    const row = radioById(STRESS_ID);
    const faults = [
        ['control missing', (d) => { delete d.controls.SA; }, /SA \(2POS\) of radios.js missing/],
        ['control unknown', (d) => { d.controls.SX = { basis: 'unknown' }; }, /SX is not in radios.js/],
        ['place outside the body', (d) => { d.controls.SA.x = -3; }, /SA: 3\.0 outside the body/],
        ['no basis', (d) => { delete d.controls.SB.basis; }, /SB: basis/],
        ['unknown with a place', (d) => { d.controls.SB.basis = 'unknown'; }, /SB: unknown, but has a place/],
        ['slider without direction', (d) => { delete d.controls.SL3.orient; }, /SL3: slider without orient/],
        ['rear element at the front', (d) => { d.controls.SI.y = 10; }, /SI: on the rear/],
        ['relative path command', (d) => { d.front.body = 'M0,0 l100,0 Z'; }, /front\.body: path may hold/],
        ['arc', (d) => { d.front.details.push({ role: 'edge', d: 'M0,0 A5,5 0 0 1 10,10' }); }, /details\[2\]: path may hold/],
        ['narrow body', (d) => { d.front.body = 'M10,0 H90 V92 H10 Z'; }, /not 100 wide/],
        ['unknown role', (d) => { d.front.details[0].role = 'logo'; }, /unknown role "logo"/],
        ['text in a shape', (d) => { d.front.details[0].text = 'BRAND'; }, /unknown key "text"/],
        ['brand name as label', (d) => { d.controls.P1.label = 'RadioX'; }, /label "RadioX"/],
        ['detail beside the body', (d) => { d.front.details[1].rect = [-6, 60, 8, 4, 1]; }, /key reaches/],
        ['antenna too long', (d) => { d.front.behind[0].rect = [48, -40, 4, 41, 1]; }, /beyond the canvas/],
        ['switch on a trim that is not there', (d) => { d.controls.SA.on = 'trim'; }, /SA: on a trim, but no trim/],
        ['one stick', (d) => { d.front.sticks.pop(); }, /two gimbals/],
        ['no source', (d) => { d.source = 'web'; }, /source/],
        ['name twice', (d) => { d.controls.P2.label = 'S1'; }, /name S1 twice/],
    ];
    test('a sound drawing has none', () => assert.deepEqual(auditDrawing(row, stressDrawing()), []));
    faults.forEach(([name, spoil, pattern]) => test(`data: ${name}`, () => {
        const drawing = stressDrawing();
        spoil(drawing);
        has(auditDrawing(row, drawing), pattern);
    }));

    const svg = renderAvatarSvg(buildRadioAvatarModel(STRESS_ID, stressDrawing()), 'front', TEXTS);
    const spoilt = (from, to) => {
        const out = svg.replace(from, to);
        assert.notEqual(out, svg);
        return auditSvg(out);
    };
    test('markup: symbol, dot, name, button, label, leader and callout over something else', () => {
        assert.deepEqual(auditSvg(svg), []);
        has(spoilt(/(radio-avatar-switch free" data-sw="SA"><circle class="radio-avatar-body-sw" cx=")[\d.]+(" cy=")[\d.]+/, '$1460$2412'), /SA symbol over left stick|left stick stick over SA symbol/);
        has(spoilt(/(data-sw="SA" data-pos="1" cx="[\d.]+" cy=")[\d.]+/, (m, a) => `${a}${/data-sw="SA" data-pos="0" cx="[\d.]+" cy="([\d.]+)/.exec(svg)[1]}`), /SA: dot over dot/);
        has(spoilt(/>SA<\/text>/, '>SAMPLE<\/text>'), /SA: (name over dot|name wider)/);
        has(spoilt(/(data-sw="SW1-SW6" data-pos="1"><rect x=")[\d.]+/, '$1530'), /SW1-SW6: button over button/);
        has(spoilt(/(radio-avatar-label-analog" x=")[\d.]+(" y=")[\d.]+/, '$1460$2412'), /label/);
        has(spoilt(/(radio-avatar-leader free" data-el="SA" points=")[^"]+/, '$1240,400 460,412'), /leader of SA over left stick/);
        has(spoilt(/(radio-avatar-box" x="10" y=")[\d.]+/, '$1-5'), /callout S\w callout beyond the canvas/);
        has(spoilt(/(radio-avatar-leader free" data-el="SB" points=")[^"]+/, '$11060,150 1000,250'), /lines of SB and SD cross|lines of SD and SB cross|leader of SB/);
    });
    test('markup: name on a screen, leader close to a name', () => {
        // Screen of the made-up radio at x 510..790, y 160 + 58 * 7 = 566 and below.
        has(spoilt(/(radio-avatar-label-block" x=")[\d.]+(" y=")[\d.]+/, '$1650$2600'), /^label SW1-SW6 on a screen$/);
        // Letters of 11 at baseline 600: y 592..600; 8 above them is too close, 12 is not.
        const at = (y) => auditSvg(svg.replace(/(radio-avatar-label-block" x=")[\d.]+(" y=")[\d.]+/, '$1150$2600')
            .replace(/(radio-avatar-leader free" data-el="SA" points=")[^"]+/, `$1100,${y} 200,${y}`)).filter((f) => /close to/.test(f));
        assert.deepEqual(at(584), ['leader of SA close to label SW1-SW6']);
        assert.deepEqual(at(580), []);
        // The own leader must not strike out the name of its block either.
        has(spoilt(/(radio-avatar-leader free" data-el="SW1-SW6" points=")[^"]+/, (m, a) => {
            const [, x, y] = /radio-avatar-label-block" x="([\d.]+)" y="([\d.]+)"/.exec(svg);
            return `${a}${x - 20},${y - 4} ${Number(x) + 20},${y - 4}`;
        }), /leader of SW1-SW6 over label SW1-SW6/);
    });
    test('markup: front face in the shoulder view cut off at its upper end', () => {
        const top = renderAvatarSvg(buildRadioAvatarModel('t22'), 'top', TEXTS);
        assert.deepEqual(auditSvg(top), []);
        const spoiltTop = top.replace(/(<clipPath id="[^"]+"><rect x="[\d.]+" y=")([\d.]+)/, (m, a, y) => `${a}${Number(y) + 40}`);
        assert.notEqual(spoiltTop, top);
        has(auditSvg(spoiltTop), /cut off at its upper end/);
    });
    test('markup: texts on the drawing are listed, callout texts are not', () => {
        assert.deepEqual(svgTexts(svg).filter((t) => /^S[A-L]$/.test(t)).sort(), ['SA', 'SB', 'SC', 'SD', 'SK', 'SL']);
        assert.ok(svgTexts(svg.replace('</svg>', '<text x="1" y="1" font-size="9">BRAND</text></svg>')).includes('BRAND'));
        assert.ok(!svgTexts(svg).includes('-'));
    });
    test('polygon helpers', () => {
        const square = pathPoints('M0,0 H10 V10 H0 Z');
        assert.deepEqual(square, [[0, 0], [10, 0], [10, 10], [0, 10]]);
        assert.deepEqual(outside(square, [5, 4]), { out: 0, edge: 4 });
        assert.deepEqual(outside(square, [13, 14]), { out: 5, edge: 5 });
    });
    test('the roles of the checks are the roles the drawing code knows', () => {
        assert.deepEqual(SHAPE_ROLES, ['part', 'panel', 'edge', 'grip', 'screen', 'key']);
    });
});

describe('look of the radio: black and white outline drawing', () => {
    const css = readFileSync(new URL('../src/css/tabs/auxiliary.css', import.meta.url), 'utf8').replace(/\/\*[^]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selectors: selector.split(',').map((x) => x.trim()), body }));
    const value = (selector, key) => rules.filter((r) => r.selectors.includes(`.tab-auxiliary ${selector}`))
        .map((r) => new RegExp(`(?:^|[\\s;])${key}: ([^;]+);`).exec(r.body)).filter(Boolean).map((m) => m[1]).pop();

    test('housing, parts, sticks, knobs: only #272727 on white, no grey areas', () => {
        const assigned = (r) => r.selectors.every((x) => x.includes('.radio-avatar-analog.used') || x.includes('.hover'));
        const radio = rules.filter((r) => r.selectors.some((x) => /radio-avatar-(outline|shape|stick|analog|knob|cut)/.test(x)) && !assigned(r));
        assert.ok(radio.length >= 6);
        radio.forEach((r) => [...r.body.matchAll(/(?:fill|stroke): ([^;]+);/g)].forEach(([, colour]) => {
            assert.ok(['#fff', '#272727', 'none'].includes(colour), `${r.selectors[0]}: ${colour}`);
        }));
    });

    test('an assigned knob or slider has the colours of a used switch', () => {
        ['fill', 'stroke'].forEach((key) => ['rect', 'circle'].forEach((shape) => {
            assert.equal(value(`.radio-avatar-analog.used ${shape}`, key), value('.radio-avatar-switch.used .radio-avatar-body-sw', key));
        }));
        assert.equal(value('.radio-avatar-analog.used .radio-avatar-knob', 'fill'), value('.radio-avatar-switch.used .radio-avatar-dot', 'fill'));
    });

    test('depth by line width; closed shapes are white, so they hide what is behind', () => {
        assert.equal(value('.radio-avatar-outline', 'stroke-width'), '3.5');
        ['.radio-avatar-shape-part', '.radio-avatar-shape-screen', '.radio-avatar-stick ellipse', '.radio-avatar-stick circle:first-child'].forEach((x) => assert.equal(value(x, 'stroke-width'), '2.25', x));
        ['.radio-avatar-shape', '.radio-avatar-stick circle', '.radio-avatar-analog rect', '.radio-avatar-cut'].forEach((x) => assert.equal(value(x, 'stroke-width'), '1.25', x));
        ['.radio-avatar-outline', '.radio-avatar-shape', '.radio-avatar-shape-part', '.radio-avatar-stick ellipse', '.radio-avatar-analog rect'].forEach((x) => assert.equal(value(x, 'fill'), '#fff', x));
        assert.equal(value('.radio-avatar-shape-edge', 'fill'), 'none');
    });
});
