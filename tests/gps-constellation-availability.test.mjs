#!/usr/bin/env node
/**
 * Rules the GPS tab applies to the receiver's two masks: the four majors from UBX-MON-GNSS,
 * SBAS, QZSS and NavIC from MON-VER. A switch is withdrawn only when the receiver is known
 * not to have it; a reporting row is shown only once confirmed. An empty mask means unknown.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    GNSS_CONSTELLATIONS,
    GNSS_EXTENDED,
    gnssMasksKnown,
    gnssNames,
    gnssIsOffered,
    gnssIsConfirmed,
    gnssWanted,
    gnssCanTry,
    gnssTry
} from '../js/gpsConstellations.js';

// The masks a real receiver reports, measured against an emulated u-blox in SITL
const M10 = 0x0F;       // GPS, GLONASS, BeiDou, Galileo
const F10 = 0x0D;       // GPS, BeiDou, Galileo, and no GLONASS
const UNKNOWN = 0x00;

// The same, for the mask INAV builds from the MON-VER extension lines
const EXT_M10 = 0x03;   // SBAS;QZSS
const EXT_F10 = 0x07;   // SBAS;QZSS and NAVIC

function major(key) {
    return GNSS_CONSTELLATIONS.find(c => c.key === key);
}

function extra(key) {
    return GNSS_EXTENDED.find(e => e.key === key);
}

test('an empty mask means unknown, so every switch stays on offer', () => {
    for (const c of GNSS_CONSTELLATIONS) {
        assert.equal(gnssIsOffered(UNKNOWN, c), true, `${c.name} should still be offered`);
    }
    assert.equal(gnssIsOffered(UNKNOWN, extra('sbas')), true);
    assert.equal(gnssMasksKnown(UNKNOWN), false);
});

test('an empty mask shows no row that only reports', () => {
    assert.equal(gnssIsConfirmed(UNKNOWN, major('gps')), false);
    assert.equal(gnssIsConfirmed(UNKNOWN, extra('qzss')), false);
    assert.equal(gnssIsConfirmed(UNKNOWN, extra('navic')), false);
});

test('an F10 keeps Galileo and BeiDou and loses GLONASS', () => {
    assert.equal(gnssIsOffered(F10, major('galileo')), true);
    assert.equal(gnssIsOffered(F10, major('beidou')), true);
    assert.equal(gnssIsOffered(F10, major('glonass')), false);
    assert.equal(gnssMasksKnown(F10), true);
});

test('an M10 keeps all three', () => {
    assert.equal(gnssIsOffered(M10, major('galileo')), true);
    assert.equal(gnssIsOffered(M10, major('beidou')), true);
    assert.equal(gnssIsOffered(M10, major('glonass')), true);
});

test('NavIC is shown on the receiver that has it and nowhere else', () => {
    assert.equal(gnssIsConfirmed(EXT_F10, extra('navic')), true);
    assert.equal(gnssIsConfirmed(EXT_M10, extra('navic')), false);
});

test('NavIC is a switch, but one that waits for the receiver to name it', () => {
    // The firmware only sends NavIC keys to receivers that list it
    assert.equal(extra('navic').box, '#gps_use_navic');
    assert.equal(gnssIsConfirmed(UNKNOWN, extra('navic')), false);
    assert.equal(gnssIsConfirmed(EXT_M10, extra('navic')), false);
    assert.equal(gnssIsConfirmed(EXT_F10, extra('navic')), true);
});

test('QZSS and SBAS are on both receivers', () => {
    for (const mask of [EXT_M10, EXT_F10]) {
        assert.equal(gnssIsConfirmed(mask, extra('qzss')), true);
        assert.equal(gnssIsOffered(mask, extra('sbas')), true);
    }
});

test('a receiver without SBAS is not asked which SBAS service to use', () => {
    // Nothing u-blox ships looks like this, but the mask is the receiver's word
    const noSbas = 0x02;    // QZSS only
    assert.equal(gnssIsOffered(noSbas, extra('sbas')), false);
});

test('the names come out in the order the tab lists them', () => {
    assert.deepEqual(gnssNames(M10), ['GPS', 'Galileo', 'BeiDou', 'GLONASS']);
    assert.deepEqual(gnssNames(F10), ['GPS', 'Galileo', 'BeiDou']);
    assert.deepEqual(gnssNames(UNKNOWN), []);
});

test('only the three constellations with a switch can be hidden', () => {
    const withBox = GNSS_CONSTELLATIONS.filter(c => c.box).map(c => c.key);
    assert.deepEqual(withBox, ['galileo', 'beidou', 'glonass']);
    // GPS has no switch: INAV never turns it off
    assert.equal(major('gps').box, undefined);
});

test('every entry points at something the tab can show', () => {
    for (const c of GNSS_CONSTELLATIONS.concat(GNSS_EXTENDED)) {
        assert.ok(c.box || c.row, `${c.name} has no control and no row`);
    }
});

const ALL = 0x0F;
const DEFAULTS = 0x0D;

// An FC with a receiver behind it: takes(mask) says whether the receiver accepts a selection. The FC
// reports 0 until the receiver has answered, delay reads later; live: false is a firmware without trials,
// lands(mask) false a write the FC never confirmed, readMs how long the link takes for a read
function bench({ supported = M10, running = DEFAULTS, takes = () => true, runs = mask => mask, delay = 3, live = true,
    lands = () => true, readMs = 0 }) {
    const state = { running, writes: [], pending: 0, clock: 0 };
    return {
        state,
        run: (selected, previous) => gnssTry({
            selected,
            previous,
            supported,
            write: async mask => {
                state.writes.push(mask);
                if (live) {
                    state.pending = delay;
                    const wanted = gnssWanted(mask, supported);
                    state.running = takes(wanted) ? runs(wanted) : state.running;
                }
                return lands(mask);
            },
            read: async () => {
                state.clock += readMs;
                return live && state.pending-- > 0 ? 0 : state.running;
            },
            wait: async ms => { state.clock += ms; },
            now: () => state.clock
        })
    };
}

test('an M10 that says 3 and runs all four keeps them', async () => {
    const b = bench({});
    assert.deepEqual(await b.run(ALL, DEFAULTS), { outcome: 'accepted', enabled: ALL });
    assert.deepEqual(b.state.writes, [ALL], 'nothing to put back');
});

test('a refused selection goes back to the one before', async () => {
    const b = bench({ takes: mask => gnssNames(mask).length <= 3 });
    assert.deepEqual(await b.run(ALL, DEFAULTS), { outcome: 'refused', enabled: DEFAULTS });
    assert.deepEqual(b.state.writes, [ALL, DEFAULTS]);
    assert.equal(b.state.running, DEFAULTS);
});

test('an accepted message with one constellation left off is a refusal too', async () => {
    // An M10 with SPG 5.00 acknowledges BeiDou next to GLONASS and does not run it (inav#12174)
    const b = bench({ runs: mask => mask & 0x02 ? mask & ~0x04 : mask });
    const result = await b.run(ALL, DEFAULTS);
    assert.equal(result.outcome, 'refused');
    assert.deepEqual(gnssNames(ALL & ~result.enabled), ['BeiDou']);
    assert.deepEqual(b.state.writes, [ALL, DEFAULTS]);
});

test('a constellation that stays on against the selection is a refusal', async () => {
    const b = bench({ takes: () => false });
    assert.equal((await b.run(0x09, DEFAULTS)).outcome, 'refused');
});

test('a receiver that never answers leaves the previous selection', async () => {
    const b = bench({ delay: Infinity });
    assert.equal((await b.run(ALL, DEFAULTS)).outcome, 'silent');
    assert.deepEqual(b.state.writes, [ALL, DEFAULTS]);
    assert.ok(b.state.clock >= 6000, 'MON-GNSS may be asked again only after 5 s');
});

test('a slow link does not stretch the trial', async () => {
    const b = bench({ delay: Infinity, readMs: 3500 });
    assert.equal((await b.run(ALL, DEFAULTS)).outcome, 'silent');
    assert.ok(b.state.clock <= 12000, `gave up after ${b.state.clock} ms`);
    assert.deepEqual(b.state.writes, [ALL, DEFAULTS], 'and the previous selection is written back');
});

test('a write the FC did not confirm is not taken for an older firmware', async () => {
    // The FC still holds the old selection and answers with its mask at once
    const b = bench({ live: false, lands: mask => mask !== ALL });
    assert.equal((await b.run(ALL, DEFAULTS)).outcome, 'silent');
    assert.deepEqual(b.state.writes, [ALL, DEFAULTS], 'it may have landed: put back');
});

test('the previous selection is written again when the FC does not confirm it', async () => {
    let lost = 1;
    const b = bench({ takes: mask => mask !== ALL, lands: mask => mask === ALL || lost-- <= 0 });
    assert.equal((await b.run(ALL, DEFAULTS)).outcome, 'refused');
    assert.deepEqual(b.state.writes, [ALL, DEFAULTS, DEFAULTS]);
});

test('a firmware that configures the receiver only at start is saved as before', async () => {
    // It goes on reporting what runs, whatever is written: that is no refusal
    const b = bench({ live: false });
    assert.equal((await b.run(ALL, DEFAULTS)).outcome, 'untested');
    assert.deepEqual(b.state.writes, [ALL], 'the selection stays, to be saved');
    assert.equal(b.state.clock, 0);
});

test('what the receiver lacks is not asked for', async () => {
    // An F10 with GLONASS ticked
    assert.equal(gnssWanted(ALL, F10), F10);
    assert.equal((await bench({ supported: F10, running: F10 }).run(ALL, 0x09)).outcome, 'accepted');
});

test('GPS always counts, ticked or not', () => {
    assert.equal(gnssWanted(0x0E, M10), ALL);
});

test('a trial needs a receiver that INAV configures and that answers MON-GNSS', () => {
    assert.equal(gnssCanTry(0x48, 3), true, 'M8');
    assert.equal(gnssCanTry(0x4A, 3), true, 'M10 and F10');
    assert.equal(gnssCanTry(0x47, 3), false, 'M7');
    assert.equal(gnssCanTry(0, 4), false, 'one INAV does not know, such as an X20');
    assert.equal(gnssCanTry(0x4A, 0), false, 'no answer');
});

test('the bits match the UBX-MON-GNSS field, not the order of the list', () => {
    assert.equal(major('gps').bit, 0x01);
    assert.equal(major('glonass').bit, 0x02);
    assert.equal(major('beidou').bit, 0x04);
    assert.equal(major('galileo').bit, 0x08);
});

test('the extension bits match the order the firmware packs them in', () => {
    assert.equal(extra('sbas').bit, 0x01);
    assert.equal(extra('qzss').bit, 0x02);
    assert.equal(extra('navic').bit, 0x04);
});
