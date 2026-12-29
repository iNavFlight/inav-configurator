#!/usr/bin/env node
/**
 * The OSD tab's layout helpers: copying the element positions of one layout to the others.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { positionsToCopy, packPosition, encodeLayoutItem } from '../js/osdLayouts.js';
import '../js/injected_methods.js';

const at = (x, y, isVisible) => ({ x: x, y: y, position: y * 30 + x, isVisible: isVisible });
const to = (layout, id, x, y) => ({ layout: layout, id: id, x: x, y: y, position: y * 30 + x });

test('copying positions lists every element of the other layouts that is elsewhere', () => {
    const layouts = [
        [at(1, 1, true), at(5, 2, true)],
        [at(1, 4, false), at(9, 9, false)],
        [at(3, 3, true), at(5, 2, true)]
    ];
    assert.deepEqual(positionsToCopy(layouts, 0), [to(1, 0, 1, 1), to(1, 1, 5, 2), to(2, 0, 1, 1)]);
});

test('the layouts stay as they are, so a failed write can be tried again', () => {
    const layouts = [
        [at(1, 1, true)],
        [at(6, 6, true)]
    ];
    const first = positionsToCopy(layouts, 0);
    assert.deepEqual(layouts[1][0], at(6, 6, true));
    assert.deepEqual(positionsToCopy(layouts, 0), first);
});

test('an element hidden in the source layout keeps its position everywhere else', () => {
    const layouts = [
        [at(0, 0, false)],
        [at(7, 3, true)]
    ];
    assert.deepEqual(positionsToCopy(layouts, 0), []);
});

test('position word and MSP2_INAV_OSD_SET_LAYOUT_ITEM as the OSD tab built them before (push8, push16)', () => {
    // the tab's former pack: (visible ? 0x2000 : 0) | ((y & 0x3F) << 6) | (x & 0x3F)
    const cases = [{ x: 0, y: 0, isVisible: false }, { x: 1, y: 2, isVisible: true }, { x: 59, y: 21, isVisible: true }, { x: 63, y: 63, isVisible: false }];
    assert.deepEqual(cases.map(packPosition), [0, 0x2081, 0x2000 + 21 * 64 + 59, 0xFFF]);
    for (const [layout, id, item] of [[0, 7, cases[1]], [3, 171, cases[2]], [2, 255, cases[3]]]) {
        assert.deepEqual(encodeLayoutItem(layout, id, packPosition(item)), [].push8(layout).push8(id).push16(packPosition(item)));
    }
});
