#!/usr/bin/env node
/**
 * Transmitter avatar of the RadioMaster Pocket, checked only through the public functions of
 * js/radioAvatar.js and js/radioAvatarSvg.js.
 *
 * Expected values written by hand from js/radioSetup/drawings/pocket.js (1 unit = 7 canvas units):
 *   shoulder: SA 15.4, SB 28.4, SE 15.6 left; SC 71.6, SD 84.6 and the wheel S1 84.4 right.
 *   SA and SD are flat latching buttons, SE is a momentary button: squares; SB and SC: circles.
 *   front: no switch, two sticks at 22.8 and 77.2 | 27.6, two trim pads without a name.
 *   Channels: SA CH5, SB CH6, SC CH7, SD CH8, SE CH9 (core first, then inventory order).
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildAvatarModel, avatarElement } from '../js/radioAvatar.js';
import { renderAvatarSvg, avatarGeometry } from '../js/radioAvatarSvg.js';
import { buildWizardView } from '../js/radioWizardPanel.js';

const TEXTS = { title: 'avatar', free: 'free', locked: 'locked', notMixed: 'no channel', unverified: 'not verified', unplaced: (list) => `Not drawn: ${list}` };
const model = (stage = 'mission') => buildAvatarModel(buildWizardView({ transmitter: 'pocket', stage }));

describe('Pocket avatar', () => {
    test('model: places, channels, sticks, wheel S1', () => {
        const m = model();
        assert.equal(m.transmitter, 'pocket');
        assert.deepEqual(['SA', 'SB', 'SC', 'SD', 'SE'].map((sw) => avatarElement(m, sw).channel), [5, 6, 7, 8, 9]);
        assert.deepEqual(['SA', 'SB', 'SE', 'SC', 'SD'].map((sw) => avatarElement(m, sw).place.face), ['top', 'top', 'top', 'top', 'top']);
        assert.deepEqual(m.sticks.map((s) => [s.side, s.x, s.y]), [['left', 22.8, 27.6], ['right', 77.2, 27.6]]);
        assert.deepEqual(m.unplaced, []);
        const s1 = avatarElement(m, 'S1');
        assert.equal(s1.unverified, false);                 // shown as "S1-Pot" in the quick start guide
        assert.deepEqual([s1.place.face, s1.place.x, s1.place.side, s1.place.form], ['top', 84.4, 'right', 'wheel']);
    });

    test('callouts: five on the shoulder, none on the front, no overlap, on the canvas', () => {
        const m = model();
        assert.equal(avatarGeometry(m, 'front').boxes.length, 0);
        const g = avatarGeometry(m, 'top');
        assert.deepEqual(g.boxes.map((b) => [b.sw, b.side]).sort(), [['SA', 'left'], ['SB', 'left'], ['SC', 'right'], ['SD', 'right'], ['SE', 'left']]);
        g.boxes.forEach((a, i) => {
            assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= g.width && a.y + a.h <= g.height, a.sw);
            g.boxes.slice(i + 1).forEach((b) => {
                const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
                assert.ok(apart, `${a.sw} overlaps ${b.sw}`);
            });
        });
    });

    test('symbols: squares for the flat buttons, circles for the levers, trims without text', () => {
        const top = renderAvatarSvg(model(), 'top', TEXTS);
        const body = (sw) => new RegExp(`radio-avatar-switch [a-z]+ editable" data-sw="${sw}"><(rect|circle) class="radio-avatar-body-sw"`).exec(top)[1];
        assert.deepEqual(['SA', 'SB', 'SC', 'SD', 'SE'].map(body), ['rect', 'circle', 'circle', 'rect', 'rect']);
        const front = renderAvatarSvg(model(), 'front', TEXTS);
        assert.equal(front.split('radio-avatar-analog').length - 1, 2);
        assert.equal(front.split('<text').length - 1, 0);
        assert.doesNotMatch(front, /Not drawn/);
    });
});
