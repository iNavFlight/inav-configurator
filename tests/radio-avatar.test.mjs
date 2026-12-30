#!/usr/bin/env node
/**
 * Modes tab, Modes & Radio Wizard panel: transmitter avatar (js/radioAvatar.js model and live
 * state, js/radioAvatarSvg.js markup), including the five failure cases of the field rule
 * (brief etappe-2b).
 *
 * Expected values written by hand from the templates/profiles and the EdgeTX/INAV facts in
 * js/radioSetup/ranges.js, never computed with the code under test:
 *   us = round(1500 + value / 2); 2-pos/momentary -1024/+1024 -> 988 / 2012, 3-pos adds 0 -> 1500.
 *   GX12 GR1 (-1024, -615, -206, 203, 612, 1021) -> 988, 1193 (1192.5 up), 1397, 1602 (1601.5 up),
 *   1806, 2011 (2010.5 up). Horus 6POS (-1024, -615, -205, 205, 615, 1024) -> 988, 1193 (1192.5 up),
 *   1398 (1397.5 up), 1603 (1602.5 up), 1808 (1807.5 up), 2012.
 *   Edges = midpoints snapped to 25 us: 3-pos 900/1250/1750/2100 (1244 -> 1250, 1756 -> 1750),
 *   2-pos 900/1500/2100, GR1 900/1100/1300/1500/1700/1900/2100,
 *   6POS 900/1100/1325/1500/1675/1900/2100 (its own edges, js/radioSetup/templates.js).
 *   INAV: start inclusive, end exclusive; < 900 and >= 2100 match no range.
 *   Channels Horus: SF CH5, SA CH6, SD CH7, SB CH8, SC CH9, SE CH10, SG CH11, SH CH12, 6POS none.
 *   Channels GX12: SA + SG CH5 (ARM pair, the lock's channel), SB CH6 (stab), SE CH7 (RTH),
 *   then in inventory order the switches used in any stage: SC CH8, SD CH9 (MISSION CHANGE), SH CH10, GR1 CH11;
 *   SF none (free, no mode in any stage).
 * Places from js/radioSetup/drawings (1 unit = 1 % of the housing width = 7 canvas units, housing at
 * x 300). Horus front: antenna 11.5 units above the housing, so y 0 is at 20 + 80.5 = 100.5.
 * Tilted shoulder view (75 deg): sin 75 = 0.9659258, cos 75 = 0.2588190; one unit of the shoulder is
 *   7 * sin = 6.761481, one of the front face 7 * cos = 1.811733; depth 35 on Horus and GX12, so the
 *   front edge is at 20 + 35 * 6.761481 = 256.652.
 *   Sticks Horus (22.8|31) r 14.2, GX12 (21.2|39.8) (78.8|39.8) r 12.2; gimbal 14.2 * 7 = 99.4,
 *   flattened 25.727; stick 4 units = 28 long, seen 28 * sin 75 = 27.046 lower; cap 0.2 of the gimbal.
 *   Strip of the front face down to gimbal + 3 units: Horus 48.2, GX12 55.
 *   Marks: front elements down to 0.35 of the height: Horus 31.15 units, GX12 28.455.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    buildAvatarModel, buildRadioAvatarModel, avatarLiveState, createAvatarLive, avatarElement,
    LIVE_OK, LIVE_OUT_OF_RANGE, LIVE_NO_SIGNAL,
} from '../js/radioAvatar.js';
import {
    renderAvatarSvg, avatarGeometry, escapeSvg, positionSymbols, tiltProjection, tiltGhosts,
} from '../js/radioAvatarSvg.js';
import { buildWizardView, normalizeWizardSetup, setCellOverride } from '../js/radioWizardPanel.js';
import { TEMPLATES, PROFILES, BOX, ACRO, findElement, positionMicros } from '../js/radioSetup/index.js';

const TEXTS = { title: 'avatar', free: 'free', locked: 'locked', notMixed: 'no channel', unverified: 'not verified', unplaced: (list) => `Not drawn: ${list}` };
const model = (transmitter, stage = 'mission', overrides = {}) => buildAvatarModel(buildWizardView({ transmitter, stage, overrides }));
const el = (tx, name) => findElement(TEMPLATES[tx], name);
const count = (text, needle) => text.split(needle).length - 1;
// channels array as FC.RC.channels: index 0 = CH1. Sticks at 1500.
const rc = (byChannel) => {
    const ch = new Array(32).fill(undefined);
    for (let i = 0; i < 4; i++) ch[i] = 1500;
    Object.keys(byChannel).forEach((c) => { ch[Number(c) - 1] = byChannel[c]; });
    return ch;
};

describe('switch output value per position', () => {
    const cases = [
        { tx: 'horus', sw: 'SA', type: '3pos', us: [988, 1500, 2012] },
        { tx: 'horus', sw: 'SF', type: '2pos', us: [988, 2012] },
        { tx: 'horus', sw: 'SH', type: 'momentary', us: [988, 2012] },
        { tx: 'gx12', sw: 'SA', type: 'momentary', us: [988, 2012] },
        { tx: 'gx12', sw: 'GR1', type: '6pos', us: [988, 1193, 1397, 1602, 1806, 2011] },
        { tx: 'horus', sw: '6POS', type: '6pos', us: [988, 1193, 1398, 1603, 1808, 2012] },
    ];
    cases.forEach(({ tx, sw, type, us }) => {
        test(`${tx} ${sw} (${type}): output value of every position`, () => {
            const element = el(tx, sw);
            assert.equal(element.type, type);
            assert.deepEqual(positionMicros(element), us);
        });
    });
});

describe('avatar model', () => {
    test('Horus mission: faces, channels, cells and lock as in the table', () => {
        const m = model('horus');
        assert.equal(m.transmitter, 'horus');
        const front = m.elements.filter((e) => e.kind === 'switch' && e.place && e.place.face === 'front').map((e) => e.name);
        const top = m.elements.filter((e) => e.kind === 'switch' && e.place && e.place.face === 'top').map((e) => e.name);
        assert.deepEqual(front.sort(), ['6POS', 'SA', 'SB', 'SC', 'SD']);
        assert.deepEqual(top.sort(), ['SE', 'SF', 'SG', 'SH']);
        const channels = {};
        m.elements.filter((e) => e.kind === 'switch').forEach((e) => { channels[e.name] = e.channel; });
        assert.deepEqual(channels, { SA: 6, SB: 8, SC: 9, SD: 7, SE: 10, SF: 5, SG: 11, SH: 12, '6POS': null });

        const sa = avatarElement(m, 'SA');
        assert.deepEqual(sa.positions.map((p) => p.modes), [[BOX.ANGLE], [ACRO], [BOX.MANUAL]]);
        // no lock (the core is only filled in)
        assert.deepEqual(sa.positions.map((p) => p.locked), [false, false, false]);
        const sd = avatarElement(m, 'SD');
        assert.deepEqual(sd.positions.map((p) => p.modes), [[BOX.NAV_POSHOLD], [], [BOX.NAV_RTH]]);
        assert.deepEqual(sd.positions.map((p) => p.locked), [false, false, false]);
        assert.deepEqual(sd.positions.map((p) => p.src), ['stage', null, 'core']);
        assert.deepEqual(avatarElement(m, 'SB').positions.map((p) => p.text), ['NAV CRUISE', '', 'NAV WP']);
        assert.deepEqual(avatarElement(m, 'SF').positions.map((p) => p.label), ['Up', 'Down']);
        assert.deepEqual(sd.edges, [900, 1250, 1750, 2100]);
    });

    test('status: used = has a channel; free switch, free 6POS, analog elements', () => {
        const m = model('horus', 'none');
        assert.equal(avatarElement(m, 'SG').used, true);    // channel from stage proving, free in none
        assert.equal(avatarElement(m, 'SG').channel, 11);
        const sixPos = avatarElement(m, '6POS');
        assert.equal(sixPos.used, false);
        assert.equal(sixPos.unverified, false);
        assert.equal(sixPos.editable, true);
        assert.equal(avatarElement(m, 'SA').unverified, false);
        assert.equal(avatarElement(m, 'S1').kind, 'pot');
        assert.equal(avatarElement(m, 'LS').kind, 'slider');
        assert.equal(avatarElement(m, 'T1').kind, 'trim');
        assert.equal(avatarElement(m, 'S1').channel, undefined);
        assert.deepEqual(m.unplaced, []);
    });

    test('GX12: ARM on the buttons SA + SG (both CH5), GR1 with six button points, anchor in the middle', () => {
        const m = model('gx12');
        const channels = {};
        m.elements.filter((e) => e.kind === 'switch').forEach((e) => { channels[e.name] = e.channel; });
        assert.deepEqual(channels, { SA: 5, SB: 6, SC: 8, SD: 9, SE: 7, SF: 10, SG: 5, SH: 11, GR1: 12 });
        // the pressed position of each: ARM, with the other one (not locked)
        assert.deepEqual(['SA', 'SG'].map((sw) => avatarElement(m, sw).positions[1]).map((p) => [p.modes, p.locked, p.pair]), [[[BOX.ARM], false, 'SG'], [[BOX.ARM], false, 'SA']]);
        const gr1 = avatarElement(m, 'GR1');
        assert.equal(gr1.place.points.length, 6);
        assert.ok(Math.abs(gr1.place.x - 50) < 1e-9);      // (35.4+39.9+44.4+55.6+60.1+64.6)/6
        assert.ok(Math.abs(gr1.place.y - 58.2) < 1e-9);
        assert.deepEqual(gr1.positions.map((p) => p.modes), [[BOX.OSD_ALT_1], [BOX.OSD_ALT_2], [BOX.OSD_ALT_3], [], [], []]);
        assert.deepEqual(gr1.edges, [900, 1100, 1300, 1500, 1700, 1900, 2100]);
        assert.deepEqual(m.unplaced, []);
    });

    test('sticks, places and names from the drawing of the row', () => {
        assert.deepEqual(model('gx12').sticks, [
            { face: 'front', side: 'left', x: 21.2, y: 39.8, r: 12.2 }, { face: 'front', side: 'right', x: 78.8, y: 39.8, r: 12.2 }]);
        const m = model('horus');
        assert.equal(m.name, 'FrSky Horus X10/X10S (Express)');
        assert.deepEqual(avatarElement(m, 'SE').place, { face: 'top', x: 12, y: 5.25, side: 'left' });
        assert.deepEqual(avatarElement(m, 'LS').place, { face: 'front', x: 1.6, y: 17.4, side: 'left', orient: 'v', len: 9 });   // SL1
        assert.equal(avatarElement(m, 'T5').place.x, 37.6);
        assert.equal(avatarElement(model('gx12'), 'S1').place.face, 'top');     // SL1, printed S1; P1 is a knob on the front
        assert.equal(avatarElement(model('gx12'), 'P1').place.face, 'front');
    });

    test('TX16S: same template, own drawing with six buttons', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'mission' });
        const m = buildAvatarModel(view, { radio: 'tx16s' });
        assert.equal(m.transmitter, 'horus');
        assert.equal(m.radio, 'tx16s');
        assert.equal(m.name, 'RadioMaster TX16S / TX16S MKII / TX16S MAX');
        assert.notEqual(m.drawing, model('horus').drawing);
        assert.equal(avatarElement(m, '6POS').place.points.length, 6);
        assert.equal(avatarElement(m, '6POS').unverified, false);
        const front = renderAvatarSvg(m, 'front', TEXTS);
        assert.equal(count(front, 'class="radio-avatar-btn" data-sw="6POS"'), 6);
        assert.match(front, /data-transmitter="tx16s"/);
    });

    test('template without a drawing: plain body with the places of the layout, sticks from the trims', () => {
        const m = buildAvatarModel(buildWizardView({ transmitter: 'horus', stage: 'mission' }), { drawing: null });
        const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
        near(avatarElement(m, 'SA').place.x, 8);                // layout 0.08 | 0.20, aspect 0.67
        near(avatarElement(m, 'SA').place.y, 13.4);
        near(m.sticks[0].x, 24);                                // T1 0.24, T2 0.62 * 67
        near(m.sticks[0].y, 41.54);
        assert.deepEqual(m.unplaced, ['T5', 'T6']);
        const front = renderAvatarSvg(m, 'front', TEXTS);
        assert.match(front, /Not drawn: T5, T6/);
        ['SA', 'SB', 'SC', 'SD', '6POS'].forEach((sw) => assert.match(front, new RegExp(`class="radio-avatar-callout [a-z ]+" data-sw="${sw}"`)));
        assert.equal(count(renderAvatarSvg(m, 'top', TEXTS), 'Not drawn'), 0);
        const gx12 = buildAvatarModel(buildWizardView({ transmitter: 'gx12', stage: 'mission' }), { drawing: null });
        assert.equal(avatarElement(gx12, 'GR1').place.points.length, 6);
    });

    test('every position cell equals the table cell (one truth)', () => {
        ['horus', 'gx12'].forEach((tx) => ['none', 'proving', 'mission'].forEach((stage) => {
            const overrides = tx === 'horus' ? { SB: { 1: [BOX.BEEPER, BOX.BLACKBOX] } } : {};
            const view = buildWizardView({ transmitter: tx, stage, overrides });
            const m = buildAvatarModel(view);
            view.rows.forEach((row) => {
                const e = avatarElement(m, row.sw);
                assert.equal(e.channel, row.channel, `${tx} ${stage} ${row.sw}`);
                row.cells.forEach((cell) => {
                    const p = e.positions[cell.pos];
                    assert.deepEqual([p.value, p.text, p.src, p.locked], [cell.value, cell.text, cell.src, cell.locked]);
                });
            });
        }));
    });

    test('user override shows up with all its modes', () => {
        const overrides = setCellOverride(TEMPLATES.horus, PROFILES.horus, {}, 'SB', 1, `${BOX.BEEPER}+${BOX.BLACKBOX}`);
        const sb = avatarElement(model('horus', 'mission', overrides), 'SB');
        assert.deepEqual(sb.positions[1].modes, [BOX.BEEPER, BOX.BLACKBOX]);
        assert.equal(sb.positions[1].src, 'user');
        assert.equal(sb.positions[1].value, '13+26');
    });

    test('unknown transmitter throws', () => {
        assert.throws(() => buildAvatarModel({ transmitter: 'taranis', rows: [] }), /Unknown transmitter/);
    });
});

describe('live state', () => {
    const armed = (id) => id === BOX.ARM;

    test('Horus mission: position, mode state on/inRange/free per switch', () => {
        const m = model('horus');
        const live = avatarLiveState(m, {
            channels: rc({ 5: 2012, 6: 1500, 7: 988, 8: 1250, 9: 1749, 10: 2099, 11: 2100, 12: 1500 }),
            activeChannels: 11, isModeActive: armed, acroActive: true,
        });
        assert.deepEqual(live, {
            SA: { signal: LIVE_OK, us: 1500, pos: 1, state: 'on', modes: [{ mode: ACRO, state: 'on' }] },
            SB: { signal: LIVE_OK, us: 1250, pos: 1, state: 'free', modes: [] },
            SC: { signal: LIVE_OK, us: 1749, pos: 1, state: 'free', modes: [] },
            SD: { signal: LIVE_OK, us: 988, pos: 0, state: 'inRange', modes: [{ mode: BOX.NAV_POSHOLD, state: 'inRange' }] },
            SE: { signal: LIVE_OK, us: 2099, pos: 2, state: 'free', modes: [] },
            SF: { signal: LIVE_OK, us: 2012, pos: 1, state: 'on', modes: [{ mode: BOX.ARM, state: 'on' }] },
            SG: { signal: LIVE_OUT_OF_RANGE, us: 2100, pos: null, state: null, modes: [] },
            SH: { signal: LIVE_NO_SIGNAL, us: null, pos: null, state: null, modes: [] },
        });
    });

    test('ACRO without the tab reporting ACRO: inRange; several modes: each its own state', () => {
        const overrides = { SB: { 1: [BOX.BEEPER, BOX.BLACKBOX] } };
        const m = model('horus', 'mission', overrides);
        const live = avatarLiveState(m, { channels: rc({ 6: 1500, 8: 1500 }), activeChannels: 16, isModeActive: (id) => id === BOX.BLACKBOX });
        assert.deepEqual(live.SA.modes, [{ mode: ACRO, state: 'inRange' }]);
        assert.equal(live.SA.state, 'inRange');
        assert.deepEqual(live.SB.modes, [{ mode: BOX.BEEPER, state: 'inRange' }, { mode: BOX.BLACKBOX, state: 'on' }]);
        assert.equal(live.SB.state, 'on');
    });

    test('switches without a channel of their own and analog elements get no live state', () => {
        // GX12: SA + SG on CH5, but CH5 is the arm lock's output, not where
        // the buttons are: no live state either, armed would show both pressed
        const live = avatarLiveState(model('gx12'), { channels: rc({ 5: 2012 }), activeChannels: 16 });
        assert.deepEqual(Object.keys(live).sort(), ['GR1', 'SB', 'SC', 'SD', 'SE', 'SF', 'SH']);
    });

    test('failure 1: value outside all ranges (failsafe, < 900, >= 2100, no number): no active position', () => {
        const m = model('horus');
        [[899, 899], [875, 875], [750, 750], [0, 0], [2100, 2100], [2250, 2250],
            [Number.NaN, null], [undefined, null], [null, null], ['1500', null]].forEach(([value, us]) => {
            const live = avatarLiveState(m, { channels: rc({ 5: value }), activeChannels: 16, isModeActive: () => true });
            assert.equal(live.SF.signal, LIVE_OUT_OF_RANGE, String(value));
            assert.equal(live.SF.us, us, String(value));
            assert.equal(live.SF.pos, null);
            assert.equal(live.SF.state, null);
            assert.deepEqual(live.SF.modes, []);
        });
    });

    test('failure 2: receiver delivers fewer channels than the switch needs: no signal', () => {
        const m = model('horus');
        const eight = avatarLiveState(m, { channels: rc({ 5: 2012, 8: 1500, 9: 1500, 12: 2012 }), activeChannels: 8 });
        assert.equal(eight.SF.signal, LIVE_OK);
        assert.equal(eight.SB.signal, LIVE_OK);      // CH8
        assert.equal(eight.SC.signal, LIVE_NO_SIGNAL); // CH9, value present but not delivered
        assert.equal(eight.SC.pos, null);
        assert.equal(eight.SH.signal, LIVE_NO_SIGNAL);
        [0, 4, undefined, Number.NaN, -1].forEach((activeChannels) => {
            const live = avatarLiveState(m, { channels: rc({ 5: 2012 }), activeChannels });
            Object.values(live).forEach((s) => assert.equal(s.signal, LIVE_NO_SIGNAL, String(activeChannels)));
        });
        assert.doesNotThrow(() => avatarLiveState(m, { channels: null, activeChannels: 16 }));
        assert.doesNotThrow(() => avatarLiveState(m));
    });

    test('failure 3: transmitter change while live data runs: new switches only, all reported changed', () => {
        const live = createAvatarLive();
        const input = { channels: rc({ 5: 2012, 6: 988, 7: 1500, 8: 1500, 9: 988, 10: 988, 11: 1500, 12: 988 }), activeChannels: 16 };
        live.attach(model('horus'));
        const horus = live.tick(input);
        assert.deepEqual(Object.keys(horus.state).sort(), ['SA', 'SB', 'SC', 'SD', 'SE', 'SF', 'SG', 'SH']);
        assert.deepEqual(live.tick(input).changed, []);
        const moved = live.tick({ ...input, channels: rc({ 5: 988, 6: 988, 7: 1500, 8: 1500, 9: 988, 10: 988, 11: 1500, 12: 988 }) });
        assert.deepEqual(moved.changed, ['SF']);
        assert.equal(moved.state.SF.pos, 0);

        live.attach(model('gx12'));
        const gx12 = live.tick({ ...input, channels: rc({ 5: 2012, 6: 988, 7: 1500, 8: 1500, 9: 988, 10: 988, 11: 1500, 12: 1500 }) });
        assert.deepEqual(Object.keys(gx12.state).sort(), ['GR1', 'SB', 'SC', 'SD', 'SE', 'SF', 'SH']);
        assert.deepEqual(gx12.changed.sort(), ['GR1', 'SB', 'SC', 'SD', 'SE', 'SF', 'SH']);
        assert.equal(gx12.state.SB.pos, 0);             // GX12 SB (stab) on CH6
        assert.deepEqual(gx12.state.SB.modes, [{ mode: BOX.ANGLE, state: 'inRange' }]);
        assert.equal(gx12.state.SE.pos, 1);             // GX12 SE (RTH) on CH7, Mid
        assert.equal(gx12.state.GR1.pos, 3);            // CH12 1500 = start of button 4 (inclusive)
        assert.equal(live.model.transmitter, 'gx12');

        const svg = renderAvatarSvg(live.model, 'front', TEXTS) + renderAvatarSvg(live.model, 'top', TEXTS);
        assert.equal(count(svg, 'data-sw="6POS"'), 0);
        assert.equal(count(svg, 'class="radio-avatar-row" data-sw="SD"'), 2);   // GX12 SD: 2-position button
    });

    test('failure 4: core cell overrides from the store are kept (no lock); the avatar shows them, unlocked', () => {
        const setup = normalizeWizardSetup({ overrides: { horus: { SF: { 1: BOX.BEEPER }, SA: { 1: BOX.HORIZON }, SD: { 2: null }, SB: { 1: BOX.BEEPER } } } });
        assert.deepEqual(setup.overrides.horus, { SF: { 1: BOX.BEEPER }, SA: { 1: BOX.HORIZON }, SD: { 2: null }, SB: { 1: BOX.BEEPER } });
        const m = model('horus', 'mission', setup.overrides.horus);
        assert.deepEqual(avatarElement(m, 'SF').positions[1].modes, [BOX.BEEPER]);
        assert.equal(avatarElement(m, 'SF').positions[1].locked, false);
        assert.deepEqual(avatarElement(m, 'SA').positions[1].modes, [BOX.HORIZON]);
        assert.deepEqual(avatarElement(m, 'SD').positions[2].modes, []);
        const svg = renderAvatarSvg(m, 'top', TEXTS);
        assert.doesNotMatch(svg, /radio-avatar-row locked/);
    });

    test('failure 5: detached (tab left, wizard off): tick does nothing and never throws', () => {
        const live = createAvatarLive();
        assert.equal(live.tick({ channels: rc({ 5: 2012 }), activeChannels: 16 }), null);
        live.attach(model('horus'));
        assert.ok(live.tick({ channels: rc({ 5: 2012 }), activeChannels: 16 }));
        live.detach();
        assert.equal(live.model, null);
        assert.equal(live.tick({ channels: rc({ 5: 2012 }), activeChannels: 16 }), null);
        assert.equal(live.tick(undefined), null);
        live.attach(null);
        assert.equal(live.tick({ channels: rc({}), activeChannels: 16 }), null);
        // Re-attached after a detach: everything counts as changed again (no stale DOM state kept).
        live.attach(model('horus'));
        assert.equal(live.tick({ channels: rc({}), activeChannels: 16 }).changed.length, 8);
    });
});

describe('SVG markup', () => {
    test('escaping', () => {
        assert.equal(escapeSvg('<a&"b>'), '&lt;a&amp;&quot;b&gt;');
    });

    test('position symbols per type', () => {
        assert.deepEqual(positionSymbols(el('horus', 'SA')), ['↑', '–', '↓']);
        assert.deepEqual(positionSymbols(el('horus', 'SF')), ['↑', '↓']);
        assert.deepEqual(positionSymbols(el('horus', 'SH')), ['○', '●']);
        assert.deepEqual(positionSymbols(el('gx12', 'GR1')), ['1', '2', '3', '4', '5', '6']);
    });

    test('Horus mission: rows per face, locked rows, free 6POS, unplaced note, channel headers', () => {
        const m = model('horus');
        const front = renderAvatarSvg(m, 'front', TEXTS);
        const top = renderAvatarSvg(m, 'top', TEXTS);
        assert.equal(count(front, 'class="radio-avatar-row'), 2 * (3 * 4 + 6));
        assert.equal(count(top, 'class="radio-avatar-row'), 2 * (3 + 2 + 3 + 2));
        // no locked rows (the core is only filled in)
        assert.equal(count(front, 'class="radio-avatar-row locked"'), 0);
        assert.equal(count(top, 'class="radio-avatar-row locked"'), 0);
        assert.equal(count(front, 'class="radio-avatar-lock"'), 0);
        assert.match(front, /class="radio-avatar-callout free editable" data-sw="6POS"/);
        assert.match(front, /class="radio-avatar-el radio-avatar-switch free editable" data-sw="6POS"/);
        assert.equal(count(front + top, 'not verified'), 0);
        assert.equal(count(front + top, 'Not drawn'), 0);
        assert.match(top, />SF → CH5</);
        assert.match(front, />SA → CH6</);
        assert.match(front, /<tspan data-mode="ACRO">ACRO<\/tspan>/);
        assert.equal(count(front, 'data-sw="SE"'), 0);
        assert.equal(count(front, 'class="radio-avatar-stick"'), 2);
        assert.equal(count(top, 'class="radio-avatar-stick"'), 0);
        assert.equal(count(front, 'class="radio-avatar-el radio-avatar-analog"'), 2 + 2 + 6);   // S1 S2, LS RS, T1-T6
    });

    test('GX12: six GR1 buttons in one click target, every switch with its channel', () => {
        const front = renderAvatarSvg(model('gx12'), 'front', TEXTS);
        assert.equal(count(front, 'class="radio-avatar-btn" data-sw="GR1"'), 6);
        assert.match(front, /<g class="radio-avatar-el radio-avatar-switch used editable" data-sw="GR1"><g class="radio-avatar-btn" /);
        // SF on the top face (AUTO LEVEL TRIM in one stage), SA is half of the ARM pair
        const top = renderAvatarSvg(model('gx12'), 'top', TEXTS);
        assert.match(top, /class="radio-avatar-callout used editable" data-sw="SF"/);
        assert.match(top, />SF → CH10</);
        assert.match(front, /class="radio-avatar-callout used editable" data-sw="SA"/);
        assert.match(front, />GR1 → CH12</);
        assert.match(front, /<tspan data-mode="42">OSD ALT 1<\/tspan>/);
    });

    test('several modes in one row: one tspan per mode', () => {
        const front = renderAvatarSvg(model('horus', 'mission', { SB: { 1: [BOX.BEEPER, BOX.BLACKBOX] } }), 'front', TEXTS);
        assert.match(front, /<tspan data-mode="13">BEEPER<\/tspan> \+ <tspan data-mode="26">BLACKBOX<\/tspan>/);
    });

    test('callouts never overlap each other and stay on the canvas', () => {
        ['horus', 'gx12'].forEach((tx) => ['front', 'top'].forEach((face) => {
            const g = avatarGeometry(model(tx), face);
            assert.ok(g.boxes.length > 0);
            g.boxes.forEach((a, i) => {
                assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= g.width && a.y + a.h <= g.height, `${tx} ${face} ${a.sw}`);
                g.boxes.slice(i + 1).forEach((b) => {
                    const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
                    assert.ok(apart, `${tx} ${face}: ${a.sw} overlaps ${b.sw}`);
                });
            });
            const svg = renderAvatarSvg(model(tx), face, TEXTS);
            assert.match(svg, new RegExp(`viewBox="0 0 ${g.width} ${g.height}"`));
            assert.doesNotMatch(svg, /NaN|undefined/);
        }));
    });
});

describe('tilted shoulder view (75 deg)', () => {
    const close = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 0.01, `${label}: ${actual} != ${expected}`);

    test('foreshortening: shoulder by sin 75, front face by cos 75', () => {
        const t = tiltProjection(model('horus'));
        close(t.topScale, 6.761, 'shoulder');
        close(t.frontScale, 1.812, 'front face');
        close(t.edgeY, 256.652, 'front edge');
    });

    test('points land where expected: rear edge on top, front edge meets the front face', () => {
        const t = tiltProjection(model('horus'));
        close(t.project('top', 50, 35).y, 20, 'rear edge');
        close(t.project('top', 50, 0).y, 256.652, 'front edge');
        close(t.project('front', 50, 0).y, 256.652, 'front face top edge');
        close(t.project('front', 13.6, 11.8).x, 395.2, 'SA x');
        close(t.project('front', 13.6, 11.8).y, 278.03, 'SA y');                     // 256.652 + 11.8 * 1.811733
        close(t.project('top', 30, 10).x, t.project('front', 30, 10).x, 'same x on both faces');
    });

    test('shoulder switches: places as in the template, symbols on them', () => {
        // Horus 0.12/0.22/0.78/0.88 | 0.15, 0.80, checked on a real radio; GX12 after the
        // maker's photos: SB | 0.27 and SG | 0.31 next to the screen, SE | 0.72 at the rear; depth 35 units.
        const expected = {
            horus: { SE: [384, 221.154], SF: [454, 67.331], SG: [916, 221.154], SH: [846, 67.331] },
            gx12: { SB: [443.5, 192.756], SG: [356, 183.29], SE: [370, 86.263], SC: [856.5, 192.756], SH: [944, 183.29], SF: [930, 86.263] },
        };
        Object.entries(expected).forEach(([tx, places]) => {
            const { symbols } = avatarGeometry(model(tx), 'top');
            assert.deepEqual(Object.keys(symbols).sort(), Object.keys(places).sort());
            Object.entries(places).forEach(([sw, [x, y]]) => {
                close(symbols[sw].placeX, x, `${tx} ${sw} x`);
                close(symbols[sw].placeY, y, `${tx} ${sw} y`);
                // GX12 SE and SF give way to the wheels S1 and S2 a little.
                const shift = Math.hypot(symbols[sw].x - x, symbols[sw].y - y);
                assert.ok(shift < (tx === 'gx12' && /S[EF]/.test(sw) ? 6 : 0.01), `${tx} ${sw} moved ${shift}`);
                const layout = TEMPLATES[tx].layout.elements[sw];
                close(300 + layout.x * 700, x, `${tx} ${sw} template x`);
                close(20 + (1 - layout.y) * 236.652, y, `${tx} ${sw} template y`);
            });
        });
    });

    test('front strip and orientation marks: upper front elements only, no callouts, no live hooks', () => {
        const horus = model('horus');
        assert.deepEqual(tiltGhosts(horus).map((e) => e.name).sort(), ['6POS', 'LS', 'RS', 'S1', 'S2', 'SA', 'SB', 'SC', 'SD']);
        const gx12 = model('gx12');
        assert.deepEqual(tiltGhosts(gx12).map((e) => e.name).sort(), ['SA', 'SD']);

        const svg = renderAvatarSvg(horus, 'top', TEXTS);
        assert.equal(count(svg, 'class="radio-avatar-ghost '), 9);
        assert.match(svg, /class="radio-avatar-ghost used" data-el="SA"/);
        assert.match(svg, /class="radio-avatar-ghost free" data-el="6POS"/);
        assert.match(svg, /class="radio-avatar-ghost analog" data-el="S1"/);
        assert.equal(count(svg, 'data-sw="SA"'), 0);       // SA keeps its callout in the front view only
        assert.equal(count(svg, 'class="radio-avatar-callout '), 4);
        assert.equal(count(svg, 'class="radio-avatar-cut"'), 1);
        const front = renderAvatarSvg(horus, 'front', TEXTS);
        assert.equal(count(front, 'radio-avatar-ghost'), 0);
        assert.equal(count(renderAvatarSvg(gx12, 'top', TEXTS), 'class="radio-avatar-ghost '), 2);
    });

    test('the geometry is kept per drawing, the state of the switches is not', () => {
        // Same drawing, first shown without any assignment, then with the template's.
        renderAvatarSvg(buildRadioAvatarModel('gx12'), 'front', TEXTS);
        const bare = renderAvatarSvg(buildRadioAvatarModel('horus'), 'top', TEXTS);
        assert.match(bare, /class="radio-avatar-ghost free" data-el="SA"/);
        const top = renderAvatarSvg(model('horus'), 'top', TEXTS);
        assert.match(top, /class="radio-avatar-ghost used" data-el="SA"/);
        assert.match(top, /class="radio-avatar-leader used" data-el="SE"/);
        assert.equal(avatarGeometry(model('horus'), 'top'), avatarGeometry(model('horus', 'none'), 'top'));
    });

    test('sticks: strip reaches below the gimbals, gimbal flattened by cos, stick shifted down by sin', () => {
        const horus = model('horus');
        const t = tiltProjection(horus);
        close(t.stripEnd, 48.2, 'Horus strip');
        close(t.stripBottom, 343.978, 'Horus strip bottom');                         // 256.652 + 48.2 * 1.811733
        const left = t.stick(horus.sticks[0]);
        close(left.cx, 459.6, 'left stick x');
        close(left.cy, 312.816, 'left stick y');                                     // 256.652 + 31 * 1.811733
        close(left.rx, 99.4, 'gimbal rx');
        close(left.ry, 25.727, 'gimbal ry');
        close(left.headY, 339.862, 'cap y');                                         // 312.816 + 27.046
        close(left.headR, 19.88, 'cap r');
        close(t.stick(horus.sticks[1]).cx, 840.4, 'right stick x');

        const gx12 = model('gx12');
        const tg = tiltProjection(gx12);
        close(tg.stripBottom, 356.297, 'GX12 strip bottom');                         // 256.652 + 55 * 1.811733
        close(tg.stick(gx12.sticks[1]).cx, 851.6, 'GX12 right stick x');
        close(tg.stick(gx12.sticks[1]).cy, 328.759, 'GX12 right stick y');           // 256.652 + 39.8 * 1.811733

        ['horus', 'gx12'].forEach((tx) => {
            const svg = renderAvatarSvg(model(tx), 'top', TEXTS);
            assert.equal(count(svg, 'class="radio-avatar-stick radio-avatar-stick-tilt"'), 2);
            assert.equal(count(svg, 'data-sw="stick'), 0);
        });
    });
});
