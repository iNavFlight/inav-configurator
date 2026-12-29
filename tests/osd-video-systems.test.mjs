#!/usr/bin/env node
/**
 * The OSD tab's video system dropdown lists every system and greys out those the serial ports
 * do not allow: without MSP DisplayPort only AUTO, PAL and NTSC, with it PAL and the HD systems.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { videoSystemChoices, needsMspDisplayPort } from '../js/osdVideoSystems.js';

// Order and index as in the firmware's videoSystem_e and OSD.constants.VIDEO_TYPES.
const VIDEO_TYPES = ['AUTO', 'PAL', 'NTSC', 'HDZERO', 'DJIWTF', 'AVATAR', 'BF43COMPAT', 'BFHDCOMPAT', 'DJI_NATIVE'];

const enabledTypes = (choices) => choices.filter((c) => c.enabled).map((c) => c.type);

test('without MSP DisplayPort all systems are listed, only AUTO, PAL and NTSC selectable', () => {
    const choices = videoSystemChoices(VIDEO_TYPES, false);
    assert.deepEqual(choices.map((c) => c.name), VIDEO_TYPES);
    assert.deepEqual(choices.map((c) => c.type), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(enabledTypes(choices), [0, 1, 2]);
    assert.equal(needsMspDisplayPort(choices), true);
});

test('with MSP DisplayPort all systems are listed, PAL and the HD systems selectable', () => {
    const choices = videoSystemChoices(VIDEO_TYPES, true);
    assert.deepEqual(choices.map((c) => c.name), VIDEO_TYPES);
    assert.deepEqual(enabledTypes(choices), [1, 3, 4, 5, 6, 7, 8]);
    assert.equal(needsMspDisplayPort(choices), false);
});

test('a system unknown to the configurator is listed but never selectable', () => {
    const choices = videoSystemChoices([...VIDEO_TYPES, 'FUTURE_HD'], true);
    assert.deepEqual(choices[9], { type: 9, name: 'FUTURE_HD', enabled: false });
    assert.equal(needsMspDisplayPort(choices), true);
});

test('the hint is not needed when only analog systems are greyed out', () => {
    assert.equal(needsMspDisplayPort(videoSystemChoices(['AUTO', 'PAL', 'NTSC'], true)), false);
    assert.equal(needsMspDisplayPort([]), false);
});

test('the OSD tab still lists the video systems in the order these tests assume', () => {
    const source = readFileSync(new URL('../tabs/osd.js', import.meta.url), 'utf8');
    const block = source.match(/VIDEO_TYPES:\s*\[([^\]]*)\]/);
    assert.ok(block, 'OSD.constants.VIDEO_TYPES not found in tabs/osd.js');
    assert.deepEqual(block[1].match(/'[^']*'/g).map((s) => s.slice(1, -1)), VIDEO_TYPES);
});
