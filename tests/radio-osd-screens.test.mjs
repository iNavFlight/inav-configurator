#!/usr/bin/env node
/**
 * The screens of the OSD layouts ALT 1-3 a preset fills (js/radioSetup/osdScreens.js) and how they are written
 * (js/radioWizardApply.js). Expected values by hand from INAV maintenance-10.x:
 *   osd_items_e (io/osd.h:212-385): RSSI_VALUE 0, CROSSHAIRS 2, ARTIFICIAL_HORIZON 3, FLYTIME 6, FLYMODE 7, MAH_DRAWN 12,
 *     GPS_SPEED 13, GPS_SATS 14, ALTITUDE 15, ROLL_PIDS 16, PITCH_PIDS 17, HOME_DIR 22, HOME_DIST 23, HEADING 24, VARIO 25,
 *     MESSAGES 30, MAIN_BATT_CELL_VOLTAGE 32, WIND_SPEED_HORIZONTAL 46, LQ_UPLINK 110, MISSION 129, FW_LEVEL_TRIM 135,
 *     MULTI_FUNCTION 144, OSD_ITEM_COUNT 172
 *   position word 00vb yyyy yyxx xxxx, visible 0x2000 (io/osd.h:35-40)
 *   MSP2_INAV_OSD_SET_LAYOUT_ITEM [layout, item, word lo, word hi] (fc_msp.c:3748-3771)
 *   grids (displayport_msp_osd.c:88-102, 454-483): PAL 30x16, NTSC 30x13, HDZERO 50x18, DJIWTF 60x22, AVATAR 53x20
 *   horizon and crosshairs around (cols / 2, rows / 2), 11 x 9 cells (osd.c:1140-1145, osd_common.h:59-60)
 * The cells of an element: its preview in the OSD tab (tabs/osd.js), evaluated here from that file.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    BOX, OSD_ITEM, OSD_FOOTPRINT, OSD_GRIDS, OSD_SCREENS, OSD_NONE, placeScreen, planOsdLayouts, osdScreenWrites,
    decodeOsdLayoutCounts, decodeOsdLayout, osdLayoutsWritten,
} from '../js/radioSetup/index.js';
import { packPosition, encodeLayoutItem } from '../js/osdLayouts.js';
import { ANALOG_VIDEO_SYSTEMS, MSP_DISPLAYPORT_VIDEO_SYSTEMS } from '../js/osdVideoSystems.js';
import { runFcApply, writeOsdLayouts } from '../js/radioWizardApply.js';

const osdSource = readFileSync(new URL('../tabs/osd.js', import.meta.url), 'utf8');

// --- the OSD tab's own definitions -----------------------------------------------------------------------------------
const between = (a, b) => {
    const i = osdSource.indexOf(a);
    const j = osdSource.indexOf(b, i);
    assert.ok(i >= 0 && j > i, a);
    return osdSource.slice(i, j);
};
function displayGroups() {
    const start = osdSource.indexOf('ALL_DISPLAY_GROUPS: [');
    const arrayStart = osdSource.indexOf('[', start);
    let depth = 0;
    for (let i = arrayStart; i < osdSource.length; i++) {
        if (osdSource[i] === '[') depth++;
        else if (osdSource[i] === ']' && --depth === 0) return osdSource.slice(arrayStart, i + 1);
    }
    throw new Error('ALL_DISPLAY_GROUPS not found');
}
// Every element of ALL_DISPLAY_GROUPS by id, its preview evaluated with these settings
function osdTabElements() {
    const settings = {};
    const prefs = { units: 1 };
    const caps = { useCRSF: true, usePitot: true };
    const groups = new Function('Settings', 'HARDWARE', 'FC', 'semver', 'i18n', '$', 'prefs',
        `var FONT = {}; ${between('var SYM = SYM || {};', 'var video_type = null;')}\n${between('FONT.symbol = function', 'OSD.constants = {')}
        var OSD = { data: { preferences: prefs } };\n${between('function altitude_alarm_unit', '// parsed fc output')}\nreturn ${displayGroups()};`,
    )({ getInputValue: (name) => settings[name] }, { capabilities: caps }, {}, {}, { getMessage: (k) => k }, () => ({}), prefs);
    const items = new Map();
    groups.forEach((g) => g.items.forEach((item) => items.set(item.id, item)));
    return { items, settings, prefs, caps };
}

describe('the elements: ids and cells as the firmware and the OSD tab have them', () => {
    test('ids of osd_items_e', () => {
        assert.deepEqual({ ...OSD_ITEM }, {
            RSSI_VALUE: 0, CROSSHAIRS: 2, ARTIFICIAL_HORIZON: 3, FLYTIME: 6, FLYMODE: 7, MAH_DRAWN: 12, GPS_SPEED: 13, GPS_SATS: 14,
            ALTITUDE: 15, ROLL_PIDS: 16, PITCH_PIDS: 17, HOME_DIR: 22, HOME_DIST: 23, HEADING: 24, VARIO: 25, MESSAGES: 30,
            MAIN_BATT_CELL_VOLTAGE: 32, WIND_SPEED_HORIZONTAL: 46, LQ_UPLINK: 110, MISSION: 129, FW_LEVEL_TRIM: 135, MULTI_FUNCTION: 144,
        });
    });
    test('the OSD tab has the same element under each id', () => {
        const { items } = osdTabElements();
        const names = Object.fromEntries(Object.values(OSD_ITEM).map((id) => [id, items.get(id)?.name]));
        assert.deepEqual(names, {
            0: 'RSSI_VALUE', 2: 'CROSSHAIRS', 3: 'ARTIFICIAL_HORIZON', 6: 'FLYTIME', 7: 'FLYMODE', 12: 'MAH_DRAWN', 13: 'GPS_SPEED',
            14: 'GPS_SATS', 15: 'ALTITUDE', 16: 'ROLL_PIDS', 17: 'PITCH_PIDS', 22: 'DIRECTION_TO_HOME', 23: 'DISTANCE_TO_HOME', 24: 'HEADING',
            25: 'VARIO', 30: 'MESSAGES', 32: 'MAIN_BATT_CELL_VOLTAGE', 46: 'WIND_SPEED_HORIZONTAL', 110: 'LQ_UPLINK', 129: 'MISSION_INFO',
            135: 'FW_LEVEL_TRIM', 144: 'MULTI FUNCTION STATUS',
        });
    });
    test('cells = the largest preview of the OSD tab over every unit, decimals and LQ setting; horizon and crosshairs not positionable', () => {
        const { items, settings, prefs, caps } = osdTabElements();
        const largest = new Map();
        for (const units of [0, 1, 2, 3, 4]) for (const volt of [1, 2]) for (const alt of [3, 4, 5]) for (const dist of [3, 4, 5])
            for (const mah of [3, 4, 5, 6]) for (const lq of [0, 1, 2]) for (const crsf of [true, false]) {
                prefs.units = units;
                Object.assign(settings, { osd_main_voltage_decimals: volt, osd_decimals_altitude: alt, osd_decimals_distance: dist, osd_mah_precision: mah, osd_crsf_lq_format: lq });
                caps.useCRSF = crsf;
                for (const id of Object.values(OSD_ITEM)) {
                    const item = items.get(id);
                    if (item.positionable === false) { largest.set(id, null); continue; }
                    const lines = (typeof item.preview === 'function' ? item.preview() : item.preview).split('\n');
                    if (lines.at(-1) === '') lines.pop();
                    const [w, h] = largest.get(id) || [0, 0];
                    largest.set(id, [Math.max(w, ...lines.map((l) => l.length)), Math.max(h, lines.length)]);
                }
            }
        assert.deepEqual(Object.fromEntries(largest), { ...OSD_FOOTPRINT });
    });
    test('grids: the OSD tab\'s, except AUTO, which gets the 13 rows of NTSC', () => {
        const table = (name) => Object.fromEntries([...between(`${name}: {`, '}').matchAll(/(\w+): (\d+)/g)].map((m) => [m[1], Number(m[2])]));
        const cols = table('VIDEO_COLS');
        const lines = table('VIDEO_LINES');
        assert.deepEqual(Object.fromEntries(Object.entries(OSD_GRIDS).filter(([name]) => name !== 'AUTO')),
            Object.fromEntries(Object.keys(cols).map((name) => [name, { cols: cols[name], rows: lines[name] }])));
        assert.deepEqual(OSD_GRIDS.AUTO, { cols: 30, rows: 13 });
        // and by hand from the firmware
        assert.deepEqual([OSD_GRIDS.PAL, OSD_GRIDS.NTSC, OSD_GRIDS.HDZERO, OSD_GRIDS.DJIWTF, OSD_GRIDS.AVATAR],
            [{ cols: 30, rows: 16 }, { cols: 30, rows: 13 }, { cols: 50, rows: 18 }, { cols: 60, rows: 22 }, { cols: 53, rows: 20 }]);
    });
});

describe('the screens on every grid', () => {
    const I = OSD_ITEM;
    const WANTED = {
        1: [I.RSSI_VALUE, I.LQ_UPLINK, I.MAIN_BATT_CELL_VOLTAGE, I.FLYMODE, I.MULTI_FUNCTION, I.GPS_SPEED, I.ALTITUDE, I.HOME_DIR, I.HOME_DIST, I.MESSAGES],
        2: [I.RSSI_VALUE, I.LQ_UPLINK, I.MAIN_BATT_CELL_VOLTAGE, I.FLYMODE, I.MULTI_FUNCTION, I.GPS_SPEED, I.ALTITUDE, I.HOME_DIR, I.HOME_DIST, I.MESSAGES,
            I.HEADING, I.MISSION, I.GPS_SATS, I.WIND_SPEED_HORIZONTAL, I.VARIO, I.FLYTIME, I.MAH_DRAWN, I.ARTIFICIAL_HORIZON, I.CROSSHAIRS],
        3: [I.RSSI_VALUE, I.LQ_UPLINK, I.MAIN_BATT_CELL_VOLTAGE, I.FLYMODE, I.MULTI_FUNCTION, I.GPS_SPEED, I.ALTITUDE, I.FW_LEVEL_TRIM, I.ROLL_PIDS, I.PITCH_PIDS],
    };
    test('the elements of each layout', () => {
        assert.deepEqual(OSD_SCREENS.map((s) => [s.layout, s.name, s.items.map((p) => p.id).sort((a, b) => a - b)]),
            [1, 2, 3].map((l) => [l, ['Minimal', 'Navigation', 'Tuning'][l - 1], WANTED[l].slice().sort((a, b) => a - b)]));
    });

    for (const [name, grid] of Object.entries(OSD_GRIDS)) {
        test(`${name} ${grid.cols} x ${grid.rows}: inside the screen, one free cell to the edge and between neighbours, the centre free`, () => {
            const cx = Math.floor(grid.cols / 2);
            const cy = Math.floor(grid.rows / 2);
            const dy = grid.rows >= 16 ? 4 : 3;    // the horizon's 9 rows; 13 rows have room for 7 of them
            for (const screen of OSD_SCREENS) {
                const cells = new Map();
                for (const p of placeScreen(screen.items, grid)) {
                    if (p.w === 0) {
                        assert.deepEqual([p.x, p.y], [cx, cy], `${screen.name} ${p.id}`);
                        continue;
                    }
                    assert.ok(p.x >= 1 && p.y >= 1 && p.x + p.w <= grid.cols - 1 && p.y + p.h <= grid.rows - 1, `${screen.name} ${p.id} at ${p.x},${p.y}`);
                    for (let y = p.y; y < p.y + p.h; y++) {
                        // the element and one cell left and right of it
                        for (let x = p.x - 1; x <= p.x + p.w; x++) {
                            const inside = x >= p.x && x < p.x + p.w;
                            const other = cells.get(`${x},${y}`);
                            assert.ok(other === undefined || (!inside && !other.inside), `${screen.name}: ${p.id} meets ${other && other.id} at ${x},${y}`);
                            if (inside) {
                                assert.ok(!(Math.abs(x - cx) <= 5 && Math.abs(y - cy) <= dy), `${screen.name}: ${p.id} in the centre at ${x},${y}`);
                            }
                            if (inside || other === undefined) cells.set(`${x},${y}`, { id: p.id, inside });
                        }
                    }
                }
            }
        });
    }

    test('PAL, ALT 1: every position by hand', () => {
        const words = osdScreenWrites(OSD_GRIDS.PAL, { layoutCount: 4, itemCount: 172 }).filter((w) => w.layout === 1).map((w) => [w.item, w.word]);
        assert.deepEqual(words, [
            [0, 0x2041], [110, 0x2045], [32, 0x2058], [7, 0x2081], [144, 0x2093], [13, 0x2141], [15, 0x2155], [22, 0x2341], [23, 0x2343], [30, 0x2381],
        ]);
    });
    test('the same element at the same place in every layout of a grid', () => {
        for (const grid of Object.values(OSD_GRIDS)) {
            const writes = osdScreenWrites(grid, { layoutCount: 4, itemCount: 172 });
            const where = new Map();
            writes.forEach((w) => {
                if (where.has(w.item)) assert.equal(w.word, where.get(w.item), `${w.item}`);
                where.set(w.item, w.word);
            });
        }
    });
});

describe('MSP: position word and payload', () => {
    test('the position word and the payload of MSP2_INAV_OSD_SET_LAYOUT_ITEM, by hand', () => {
        assert.equal(packPosition({ x: 5, y: 3, isVisible: false }), 0xC5);
        assert.equal(packPosition({ x: 1, y: 2, isVisible: true }), 0x2081);
        assert.equal(packPosition({ x: 59, y: 21, isVisible: true }), 0x2000 + 21 * 64 + 59);
        assert.deepEqual(encodeLayoutItem(1, 7, 0x2081), [1, 7, 0x81, 0x20]);
        assert.deepEqual(encodeLayoutItem(3, 144, 0x2381), [3, 144, 0x81, 0x23]);
    });
    test('words the plan sends, by hand: altitude on DJIWTF, the PID rows on PAL and HDZERO', () => {
        const writes = (grid) => osdScreenWrites(OSD_GRIDS[grid], { layoutCount: 4, itemCount: 172 });
        const find = (list, layout, item) => list.find((w) => w.layout === layout && w.item === item).word;
        assert.equal(find(writes('DJIWTF'), 1, OSD_ITEM.ALTITUDE), 0x2233);        // x 51, y 8
        assert.equal(find(writes('PAL'), 3, OSD_ITEM.PITCH_PIDS), 0x2385);         // x 5, y 14
        assert.equal(find(writes('HDZERO'), 3, OSD_ITEM.ROLL_PIDS), 0x23CF);       // x 15, y 15
        assert.equal(find(writes('PAL'), 2, OSD_ITEM.ARTIFICIAL_HORIZON), 0x2000 + 8 * 64 + 15);
    });
    test('answers of MSP2_INAV_OSD_LAYOUTS', () => {
        const view = (bytes) => new DataView(Uint8Array.from(bytes).buffer);
        assert.deepEqual(decodeOsdLayoutCounts(view([4, 172])), { layoutCount: 4, itemCount: 172 });
        assert.equal(decodeOsdLayoutCounts(view([4])), null);
        assert.deepEqual(decodeOsdLayout(view([0x41, 0x20, 0x81, 0x03, 0, 0]), 3), [0x2041, 0x0381, 0]);
        assert.equal(decodeOsdLayout(view([0x41, 0x20, 0x81]), 2), null);
    });
});

// An FC as read: layouts 0-3 with items words, changes { [layout]: { [item]: word } }
const fcOsd = (changes = {}, { layoutCount = 4, itemCount = 172 } = {}) => ({
    layoutCount, itemCount,
    layouts: Array.from({ length: Math.min(layoutCount, 4) }, (_, l) => Array.from({ length: itemCount }, (_, i) => (changes[l] && changes[l][i]) || 0)),
});
const PRESET = [BOX.ARM, BOX.ANGLE, BOX.OSD_OFF, BOX.OSD_ALT_1, BOX.OSD_ALT_2, BOX.OSD_ALT_3];
const plan = (options) => planOsdLayouts({ modeIds: PRESET, current: fcOsd(), videoSystem: 'PAL', osdFeature: true, ...options });
const codes = (p) => p.findings.map((f) => [f.code, f.level]);

describe('when the layouts are written', () => {
    test('ALT 1-3 empty: all three, nothing else; layout 0 never', () => {
        const p = plan({ current: fcOsd({ 0: { 7: 0x2000 | 0x30C, 30: 0x2341 } }) });
        assert.deepEqual([p.action, p.grid, p.writes.length, codes(p)], ['write', { name: 'PAL', cols: 30, rows: 16 }, 10 + 19 + 10, []]);
        assert.deepEqual([...new Set(p.writes.map((w) => w.layout))], [1, 2, 3]);
        assert.ok(p.writes.every((w) => w.word & 0x2000));
    });
    test('one element shown in one of them: untouched, and said so', () => {
        for (const layout of [1, 2, 3]) {
            const p = plan({ current: fcOsd({ [layout]: { 12: 0x2000 } }) });
            assert.deepEqual([p.action, p.writes, codes(p)], ['configured', [], [['CONFIGURED', 'info']]]);
        }
        // hidden elements at other places are no setup: still empty
        assert.equal(plan({ current: fcOsd({ 2: { 12: 0x0345 } }) }).action, 'write');
    });
    test('they hold the wizard\'s screens already: nothing to write', () => {
        const filled = fcOsd();
        osdScreenWrites(OSD_GRIDS.PAL, filled).forEach((w) => { filled.layouts[w.layout][w.item] = w.word; });
        const p = plan({ current: filled });
        assert.deepEqual([p.action, p.writes, codes(p)], ['done', [], [['DONE', 'info']]]);
        // BF43COMPAT has the grid of PAL (30 x 16): the same screens, done as well
        assert.equal(plan({ current: filled, videoSystem: 'BF43COMPAT' }).action, 'done');
    });
    test('the wizard\'s own screens of another grid: written again for the new video system', () => {
        const filled = fcOsd();
        osdScreenWrites(OSD_GRIDS.PAL, filled).forEach((w) => { filled.layouts[w.layout][w.item] = w.word; });
        const p = plan({ current: filled, videoSystem: 'HDZERO' });
        // all 39 elements again (10 + 19 + 10, none falls off the larger grid), at the places of an empty FC
        assert.deepEqual([p.action, p.grid, p.writes.length, codes(p)], ['write', { name: 'HDZERO', cols: 50, rows: 18 }, 39, [['REWRITE', 'info']]]);
        assert.deepEqual(p.writes, plan({ videoSystem: 'HDZERO' }).writes);
        assert.deepEqual(p.findings[0].i18n, { key: 'auxiliaryRadioWizardOsd_REWRITE', params: ['30 x 16', 'HDZERO'] });
        // by hand: the pitch PID row of ALT 3 moves from x 5, y 14 (PAL) to x 15, y 16 (HDZERO: (50 - 19) / 2, 18 - 1 - 1)
        const word = (list) => list.find((w) => w.layout === 3 && w.item === OSD_ITEM.PITCH_PIDS).word;
        assert.equal(filled.layouts[3][OSD_ITEM.PITCH_PIDS], 0x2385);
        assert.equal(word(p.writes), 0x2000 + 16 * 64 + 15);
        // and back from HDZERO to the analog grid of AUTO / NTSC (30 x 13)
        const hd = fcOsd();
        p.writes.forEach((w) => { hd.layouts[w.layout][w.item] = w.word; });
        const back = plan({ current: hd, videoSystem: 'NTSC' });
        assert.deepEqual([back.action, back.writes.length, back.findings[0].i18n.params], ['write', 39, ['50 x 18', 'NTSC']]);
        // every grid keeps all 39 elements, so a rewrite never has one to hide (the hide branch of planOsdLayouts stays
        // a guard for screens that may change)
        Object.values(OSD_GRIDS).forEach((grid) => assert.equal(osdScreenWrites(grid, fcOsd()).length, 39));
    });
    test('another grid, but not exactly the wizard\'s screens: someone else\'s, untouched', () => {
        const filled = fcOsd();
        osdScreenWrites(OSD_GRIDS.PAL, filled).forEach((w) => { filled.layouts[w.layout][w.item] = w.word; });
        // one element moved, one hidden, one more: each makes the layouts the pilot's
        const moved = fcOsd(); moved.layouts = filled.layouts.map((l) => l.slice()); moved.layouts[1][OSD_ITEM.RSSI_VALUE] = 0x2042;
        const hidden = fcOsd(); hidden.layouts = filled.layouts.map((l) => l.slice()); hidden.layouts[1][OSD_ITEM.RSSI_VALUE] = 0x0041;
        const extra = fcOsd(); extra.layouts = filled.layouts.map((l) => l.slice()); extra.layouts[1][OSD_ITEM.GPS_SATS] = 0x2001;
        for (const current of [moved, hidden, extra]) {
            const p = plan({ current, videoSystem: 'HDZERO' });
            assert.deepEqual([p.action, p.writes, codes(p)], ['configured', [], [['CONFIGURED', 'info']]]);
        }
        // the video system not known: nothing written, as before
        assert.equal(plan({ current: filled, videoSystem: null }).action, 'configured');
    });
    test('the grid of the video system: AUTO as NTSC, the HD systems their own', () => {
        assert.deepEqual(plan({ videoSystem: 'AUTO' }).writes, plan({ videoSystem: 'NTSC' }).writes);
        assert.notDeepEqual(plan({ videoSystem: 'AUTO' }).writes, plan({ videoSystem: 'PAL' }).writes);
        assert.deepEqual(plan({ videoSystem: 'BFHDCOMPAT' }).writes, plan({ videoSystem: 'AVATAR' }).writes);
        assert.deepEqual(plan({ videoSystem: 'DJIWTF' }).grid, { name: 'DJIWTF', cols: 60, rows: 22 });
    });
    test('the video system has to suit the ports, as the OSD tab enforces it on opening: else nothing, a note', () => {
        const grid = (options) => { const p = plan(options); return [p.action, p.grid, p.writes.length, codes(p)]; };
        // MSP DisplayPort: AUTO and NTSC become HDZERO in the OSD tab
        for (const videoSystem of ['AUTO', 'NTSC']) {
            assert.deepEqual(grid({ displayPort: true, videoSystem }), ['none', null, 0, [['VIDEO_NEEDS_HD', 'info']]], videoSystem);
        }
        assert.deepEqual(plan({ displayPort: true, videoSystem: 'AUTO' }).findings[0].i18n, { key: 'auxiliaryRadioWizardOsd_VIDEO_NEEDS_HD', params: ['AUTO'] });
        assert.deepEqual(grid({ displayPort: true, videoSystem: 'HDZERO' }), ['write', { name: 'HDZERO', cols: 50, rows: 18 }, 39, []]);
        assert.deepEqual(grid({ displayPort: true, videoSystem: 'PAL' }), ['write', { name: 'PAL', cols: 30, rows: 16 }, 39, []]);   // PAL stays there
        // analog OSD chip: AUTO as before, an HD system becomes AUTO in the OSD tab
        assert.deepEqual(grid({ displayPort: false, videoSystem: 'AUTO' }), ['write', { name: 'AUTO', cols: 30, rows: 13 }, 39, []]);
        assert.deepEqual(grid({ displayPort: false, videoSystem: 'HDZERO' }), ['none', null, 0, [['VIDEO_NEEDS_ANALOG', 'info']]]);
        // ports not read: as before
        assert.equal(plan({ displayPort: null, videoSystem: 'AUTO' }).action, 'write');
        // ALT 1-3 holding the screens for AUTO on a DisplayPort FC are not called the wizard's
        const filled = fcOsd();
        osdScreenWrites(OSD_GRIDS.AUTO, filled).forEach((w) => { filled.layouts[w.layout][w.item] = w.word; });
        assert.equal(plan({ current: filled, displayPort: true, videoSystem: 'AUTO' }).action, 'configured');
    });
    test('which systems suit which ports: the lists of the OSD tab', () => {
        const indexes = (name) => JSON.parse(new RegExp(`const ${name} = (\\[[\\d,]+\\]);`).exec(osdSource)[1]);
        const types = [...between('VIDEO_TYPES: [', ']').matchAll(/'(\w+)'/g)].map((m) => m[1]);
        assert.deepEqual(indexes('mspVideoSystem').map((i) => types[i]), MSP_DISPLAYPORT_VIDEO_SYSTEMS);
        assert.deepEqual(indexes('analogVideoSystem').map((i) => types[i]), ANALOG_VIDEO_SYSTEMS);
    });
    test('only items the FC knows, only layouts it has', () => {
        const few = plan({ current: fcOsd({}, { itemCount: 111 }) });
        assert.deepEqual([few.action, few.writes.some((w) => w.item >= 111), few.writes.length], ['write', false, 39 - 5]);   // MISSION, FW_LEVEL_TRIM, MULTI FUNCTION x3 gone; 110 stays
        assert.equal(few.writes.filter((w) => w.item === OSD_ITEM.LQ_UPLINK).length, 3);
        const two = plan({ current: fcOsd({}, { layoutCount: 3 }) });
        assert.deepEqual([...new Set(two.writes.map((w) => w.layout))], [1, 2]);
        const none = plan({ current: fcOsd({}, { layoutCount: 1 }) });
        assert.deepEqual([none.action, none.writes, codes(none)], ['none', [], [['NO_OSD', 'info']]]);
    });
    test('nothing written, with a note: no OSD, not read, OSD feature off, unknown video system', () => {
        const cases = [
            [{ current: OSD_NONE }, 'NO_OSD'], [{ current: null }, 'UNREAD'], [{ current: { layoutCount: 4, itemCount: 172, layouts: [] } }, 'UNREAD'],
            [{ current: fcOsd({}, { itemCount: 172 }), osdFeature: false }, 'OSD_OFF'], [{ videoSystem: 'FUTURE_HD' }, 'VIDEO_UNKNOWN'], [{ videoSystem: null }, 'VIDEO_UNKNOWN'],
        ];
        for (const [options, code] of cases) {
            const p = plan(options);
            assert.deepEqual([p.action, p.writes, codes(p)], ['none', [], [[code, 'info']]], code);
        }
        // the OSD feature not read yet does not stop it
        assert.equal(plan({ osdFeature: null }).action, 'write');
    });
    test('the Custom model, or a model without OSD ALT 1-3: nothing, not even a note', () => {
        for (const current of [fcOsd(), null, OSD_NONE]) {
            assert.deepEqual(planOsdLayouts({ modeIds: [BOX.ARM, BOX.MULTI_FUNCTION], current, videoSystem: 'PAL', osdFeature: true }), { action: 'none', grid: null, writes: [], findings: [] });
        }
    });
});

describe('MULTI FUNCTION needs its element', () => {
    const MF = PRESET.concat(BOX.MULTI_FUNCTION);
    test('layout 0 without it: a note, that ALT 1-3 have it when they are filled or hold the screens', () => {
        const p = plan({ modeIds: MF });
        assert.deepEqual([p.action, codes(p)], ['write', [['MULTI_FUNCTION', 'info']]]);
        assert.deepEqual(p.findings[0].i18n, { key: 'auxiliaryRadioWizardOsd_MULTI_FUNCTION', params: ['S1'] });
        const set = plan({ modeIds: MF, current: fcOsd({ 1: { 7: 0x2000 } }) });
        assert.deepEqual(codes(set), [['CONFIGURED', 'info'], ['MULTI_FUNCTION_ADD', 'info']]);
        assert.deepEqual(codes(plan({ modeIds: MF, osdFeature: false })), [['OSD_OFF', 'info'], ['MULTI_FUNCTION_ADD', 'info']]);
    });
    test('layout 0 shows it, or the model has no MULTI FUNCTION: no note', () => {
        assert.deepEqual(codes(plan({ modeIds: MF, current: fcOsd({ 0: { 144: 0x2000 | 0x104 } }) })), []);
        assert.deepEqual(codes(plan({ modeIds: MF, current: fcOsd({ 0: { 144: 0x0104 } }) })), [['MULTI_FUNCTION', 'info']]);   // there but hidden
        assert.deepEqual(codes(plan({})), []);
    });
});

describe('writing: read again, plan again, write, read back, store', () => {
    // An FC in memory: send() sets the word, save() stores
    function fakeFc({ current = fcOsd(), keep = true, saveOk = true, sendFails = false, readFails = false } = {}) {
        const log = [];
        const state = JSON.parse(JSON.stringify(current));
        return {
            log, state,
            read: async () => { log.push('read'); if (readFails) throw new Error('x'); return JSON.parse(JSON.stringify(state)); },
            send: async (w) => {
                log.push(encodeLayoutItem(w.layout, w.item, w.word).join(','));
                if (sendFails) throw new Error('x');
                if (keep) state.layouts[w.layout][w.item] = w.word;
            },
            save: async () => { log.push('eeprom'); return saveOk; },
        };
    }
    const replan = (current) => planOsdLayouts({ modeIds: PRESET, current, videoSystem: 'PAL', osdFeature: true });
    const planned = plan({}).writes;
    test('saved: every write, read back, EEPROM; layout 0 not touched', async () => {
        const f = fakeFc({ current: fcOsd({ 0: { 7: 0x2081 } }) });
        assert.deepEqual(await writeOsdLayouts({ ...f, replan, planned }), { status: 'saved', reason: null });
        assert.deepEqual([f.log[0], f.log[1], f.log.at(-2), f.log.at(-1), f.log.length], ['read', '1,0,65,32', 'read', 'eeprom', 39 + 3]);
        assert.deepEqual(f.state.layouts[0], fcOsd({ 0: { 7: 0x2081 } }).layouts[0]);
        assert.equal(osdLayoutsWritten(planned, f.state), true);
    });
    test('the FC changed since the confirmation, or is not readable: nothing sent', async () => {
        const f = fakeFc({ current: fcOsd({ 2: { 12: 0x2000 } }) });
        assert.deepEqual(await writeOsdLayouts({ ...f, replan, planned }), { status: 'nothingSent', reason: 'changed' });
        assert.deepEqual(f.log, ['read']);
        assert.deepEqual(await writeOsdLayouts({ ...fakeFc({ readFails: true }), replan, planned }), { status: 'nothingSent', reason: 'error' });
        const gone = { ...fakeFc(), read: async () => null };
        assert.deepEqual(await writeOsdLayouts({ ...gone, replan, planned }), { status: 'nothingSent', reason: 'error' });
        const noOsd = { ...fakeFc(), read: async () => OSD_NONE };
        assert.deepEqual(await writeOsdLayouts({ ...noOsd, replan, planned }), { status: 'nothingSent', reason: 'changed' });
    });
    test('not taken, not stored, lost on the way', async () => {
        assert.deepEqual(await writeOsdLayouts({ ...fakeFc({ keep: false }), replan, planned }), { status: 'notStored', reason: 'readBack' });
        assert.deepEqual(await writeOsdLayouts({ ...fakeFc({ saveOk: false }), replan, planned }), { status: 'notStored', reason: 'eeprom' });
        assert.deepEqual(await writeOsdLayouts({ ...fakeFc({ sendFails: true }), replan, planned }), { status: 'unconfirmed', reason: 'error' });
    });
    test('read back: every word in its layout', () => {
        const writes = [{ layout: 1, item: 7, word: 0x2081 }, { layout: 3, item: 30, word: 0x2381 }];
        assert.equal(osdLayoutsWritten(writes, fcOsd({ 1: { 7: 0x2081 }, 3: { 30: 0x2381 } })), true);
        assert.equal(osdLayoutsWritten(writes, fcOsd({ 1: { 7: 0x2081 }, 3: { 30: 0x0381 } })), false);
        assert.equal(osdLayoutsWritten(writes, null), false);
    });
});

describe('in the apply: modes, adjustment ranges, OSD layouts, then the video system', () => {
    const apply = async ({ adjust = { status: 'saved', reason: null }, osd = { status: 'saved', reason: null }, withAdjust = true } = {}) => {
        const steps = [];
        const result = await runFcApply({
            blocker: () => null, confirm: async () => true, unchanged: () => true, setModes: () => () => {}, connected: () => true,
            saveModes: async () => { steps.push('modes'); return { status: 'saved' }; },
            writeAdjustments: withAdjust ? async () => { steps.push('adjust'); return adjust; } : null,
            writeOsd: async () => { steps.push('osd'); return osd; },
            writeVideo: async () => { steps.push('video'); return { status: 'saved' }; },
            pollMs: 1, timeoutMs: 1000,
        });
        return { result, steps };
    };
    test('all saved: in this order', async () => {
        const ok = { status: 'saved', reason: null };
        assert.deepEqual(await apply(), { result: { status: 'saved', adjust: ok, osd: ok, video: { status: 'saved' } }, steps: ['modes', 'adjust', 'osd', 'video'] });
        assert.deepEqual(await apply({ withAdjust: false }), { result: { status: 'saved', osd: ok, video: { status: 'saved' } }, steps: ['modes', 'osd', 'video'] });
    });
    test('the OSD layouts not stored: no video system; the adjustment ranges not stored: neither', async () => {
        const failed = { status: 'notStored', reason: 'eeprom' };
        assert.deepEqual((await apply({ osd: failed })).steps, ['modes', 'adjust', 'osd']);
        assert.deepEqual((await apply({ osd: failed })).result.video, null);
        assert.deepEqual(await apply({ adjust: failed }), { result: { status: 'saved', adjust: failed, video: null }, steps: ['modes', 'adjust'] });
    });
});
