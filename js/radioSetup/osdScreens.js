'use strict';

// The screens of the OSD layouts ALT 1-3 that a preset switches with its knob S1. They are written only while all three are
// empty on the flight controller, or hold exactly the wizard's own screens for another grid.
//
// INAV maintenance-10.x, src/main:
//   - MSP2_INAV_OSD_SET_LAYOUT_ITEM stores without any range check (fc/fc_msp.c:3748-3771): layout and item are checked
//     here
//   - MULTI FUNCTION runs only while its element is drawn (io/osd.c:4070-4074)
//   - INAV has no element for the active adjustment; the roll and pitch PID elements blink the selected term, FW LEVEL
//     TRIM its value (io/osd.c:1621-1660, 3322-3328)

import { BOX } from './modes.js';
import { OSD_KNOB } from './presets.js';
import { OSD_VISIBLE_FLAG, packPosition } from '../osdLayouts.js';
import { ANALOG_VIDEO_SYSTEMS, MSP_DISPLAYPORT_VIDEO_SYSTEMS } from '../osdVideoSystems.js';

// osd_items_e (io/osd.h:212-385)
export const OSD_ITEM = Object.freeze({
    RSSI_VALUE: 0, CROSSHAIRS: 2, ARTIFICIAL_HORIZON: 3, FLYTIME: 6, FLYMODE: 7, MAH_DRAWN: 12, GPS_SPEED: 13, GPS_SATS: 14,
    ALTITUDE: 15, ROLL_PIDS: 16, PITCH_PIDS: 17, HOME_DIR: 22, HOME_DIST: 23, HEADING: 24, VARIO: 25, MESSAGES: 30,
    MAIN_BATT_CELL_VOLTAGE: 32, WIND_SPEED_HORIZONTAL: 46, LQ_UPLINK: 110, MISSION: 129, FW_LEVEL_TRIM: 135, MULTI_FUNCTION: 144,
});

// Cells an element takes, [columns, rows]: its largest preview in the OSD tab over every unit and decimals setting, which
// tests/radio-osd-screens.test.mjs checks. null: drawn by the firmware around the centre, not where its position says.
export const OSD_FOOTPRINT = Object.freeze({
    [OSD_ITEM.RSSI_VALUE]: [3, 1],
    [OSD_ITEM.CROSSHAIRS]: null,
    [OSD_ITEM.ARTIFICIAL_HORIZON]: null,
    [OSD_ITEM.FLYTIME]: [6, 1],
    [OSD_ITEM.FLYMODE]: [4, 1],
    [OSD_ITEM.MAH_DRAWN]: [7, 1],
    [OSD_ITEM.GPS_SPEED]: [4, 1],
    [OSD_ITEM.GPS_SATS]: [4, 1],
    [OSD_ITEM.ALTITUDE]: [8, 1],
    [OSD_ITEM.ROLL_PIDS]: [19, 1],
    [OSD_ITEM.PITCH_PIDS]: [19, 1],
    [OSD_ITEM.HOME_DIR]: [1, 1],
    [OSD_ITEM.HOME_DIST]: [7, 1],
    [OSD_ITEM.HEADING]: [5, 1],
    [OSD_ITEM.VARIO]: [1, 5],
    [OSD_ITEM.MESSAGES]: [28, 1],
    [OSD_ITEM.MAIN_BATT_CELL_VOLTAGE]: [5, 1],
    [OSD_ITEM.WIND_SPEED_HORIZONTAL]: [6, 1],
    [OSD_ITEM.LQ_UPLINK]: [6, 1],
    [OSD_ITEM.MISSION]: [10, 1],
    [OSD_ITEM.FW_LEVEL_TRIM]: [9, 1],
    [OSD_ITEM.MULTI_FUNCTION]: [10, 1],
});

// By the names of the FC's osd_video_system table (io/displayport_msp_osd.c:88-102, 454-483; drivers/max7456.h:36-37).
// AUTO on an analog OSD chip is NTSC or PAL, so it gets the screen of 13 rows.
export const OSD_GRIDS = Object.freeze({
    AUTO: { cols: 30, rows: 13 }, PAL: { cols: 30, rows: 16 }, NTSC: { cols: 30, rows: 13 }, HDZERO: { cols: 50, rows: 18 },
    DJIWTF: { cols: 60, rows: 22 }, AVATAR: { cols: 53, rows: 20 }, BF43COMPAT: { cols: 30, rows: 16 }, BFHDCOMPAT: { cols: 53, rows: 20 },
    DJI_NATIVE: { cols: 53, rows: 20 },
});

// Cells kept free at the edge of the screen (analog overscan)
const OSD_MARGIN = 1;

// Where an element goes: h 'L' / 'C' / 'R' = from the left edge, centred, from the right edge, col cells further in;
// v 'T' / 'B' = row rows from the top / bottom edge, 'M' = row rows from the centre row
const at = (id, h, v, row = 0, col = 0) => Object.freeze({ id, h, v, row, col });
const I = OSD_ITEM;
const RSSI = at(I.RSSI_VALUE, 'L', 'T', 0, 0);
const LQ = at(I.LQ_UPLINK, 'L', 'T', 0, 4);
const CELL = at(I.MAIN_BATT_CELL_VOLTAGE, 'R', 'T', 0);
const FLYMODE = at(I.FLYMODE, 'L', 'T', 1);
const MULTI = at(I.MULTI_FUNCTION, 'R', 'T', 1);
const SPEED = at(I.GPS_SPEED, 'L', 'M', -3);
const ALTITUDE = at(I.ALTITUDE, 'R', 'M', -3);
const HOME_DIR = at(I.HOME_DIR, 'L', 'B', 1, 0);
const HOME_DIST = at(I.HOME_DIST, 'L', 'B', 1, 2);
const MESSAGES = at(I.MESSAGES, 'C', 'B', 0);

// An element keeps its place in every screen it is in, so S1 changes only what is shown. RSSI and uplink LQ are both
// there because the receiver is not known.
export const OSD_SCREENS = Object.freeze([
    Object.freeze({ layout: 1, name: 'Minimal', items: Object.freeze([RSSI, LQ, CELL, FLYMODE, MULTI, SPEED, ALTITUDE, HOME_DIR, HOME_DIST, MESSAGES]) }),
    Object.freeze({
        layout: 2, name: 'Navigation', items: Object.freeze([
            RSSI, LQ, CELL, FLYMODE, MULTI, SPEED, ALTITUDE, HOME_DIR, HOME_DIST, MESSAGES,
            at(I.HEADING, 'C', 'T', 0), at(I.MISSION, 'L', 'T', 1, 5), at(I.GPS_SATS, 'L', 'M', 3), at(I.WIND_SPEED_HORIZONTAL, 'L', 'M', 0),
            at(I.VARIO, 'R', 'M', -2), at(I.FLYTIME, 'R', 'M', 3), at(I.MAH_DRAWN, 'R', 'B', 1),
            at(I.ARTIFICIAL_HORIZON), at(I.CROSSHAIRS),
        ]),
    }),
    Object.freeze({
        layout: 3, name: 'Tuning', items: Object.freeze([
            RSSI, LQ, CELL, FLYMODE, MULTI, SPEED, ALTITUDE,
            at(I.FW_LEVEL_TRIM, 'L', 'T', 1, 5), at(I.ROLL_PIDS, 'C', 'B', 1), at(I.PITCH_PIDS, 'C', 'B', 0),
        ]),
    }),
]);

// w = h = 0 for an element the firmware places itself
export function placeScreen(items, grid) {
    return items.map(({ id, h, v, row, col }) => {
        const size = OSD_FOOTPRINT[id];
        if (!size) {
            return { id, x: Math.floor(grid.cols / 2), y: Math.floor(grid.rows / 2), w: 0, h: 0 };
        }
        const [w, rows] = size;
        const x = h === 'L' ? OSD_MARGIN + col : h === 'R' ? grid.cols - OSD_MARGIN - col - w : Math.floor((grid.cols - w) / 2) + col;
        const y = v === 'T' ? OSD_MARGIN + row : v === 'B' ? grid.rows - OSD_MARGIN - row - rows : Math.floor(grid.rows / 2) + row;
        return { id, x, y, w, h: rows };
    });
}

// The position word has 6 bits each for x and y
const fits = (p, grid) => p.x >= 0 && p.y >= 0 && p.x + p.w <= grid.cols && p.y + p.h <= grid.rows && p.x < 64 && p.y < 64;

// The FC has no OSD: MSP2_INAV_OSD_LAYOUTS answered with an error
export const OSD_NONE = 'none';

const ALT_IDS = [BOX.OSD_ALT_1, BOX.OSD_ALT_2, BOX.OSD_ALT_3];
const info = (code, text, params = []) => ({ level: 'info', code, text, i18n: { key: `auxiliaryRadioWizardOsd_${code}`, params: params.map(String) } });

// Layout 0 is never written
const altLayouts = (current) => OSD_SCREENS.map((s) => s.layout).filter((layout) => layout < current.layoutCount);

function readable(current) {
    return Boolean(current) && Number.isInteger(current.layoutCount) && Number.isInteger(current.itemCount) && Array.isArray(current.layouts)
        && current.layouts.length >= Math.min(current.layoutCount, OSD_SCREENS.length + 1)
        && current.layouts.slice(0, Math.min(current.layoutCount, OSD_SCREENS.length + 1)).every((words) => Array.isArray(words) && words.length === current.itemCount);
}

function sameWrites(shown, writes) {
    return JSON.stringify(shown) === JSON.stringify(writes.slice().sort((a, b) => a.layout - b.layout || a.item - b.item));
}

export function osdScreenWrites(grid, current) {
    const layouts = altLayouts(current);
    return OSD_SCREENS.filter((s) => layouts.includes(s.layout)).flatMap((screen) => placeScreen(screen.items, grid)
        .filter((p) => p.id < current.itemCount && p.id <= 0xFF && fits(p, grid))
        .map((p) => ({ layout: screen.layout, item: p.id, word: packPosition({ x: p.x, y: p.y, isVisible: true }) })));
}

// current: null = not read, OSD_NONE, or { layoutCount, itemCount, layouts }; videoSystem: as it will be after the write;
// displayPort, osdFeature: null = not read.
// action: 'done' = ALT 1-3 hold exactly these screens, 'configured' = something else, which stays untouched.
export function planOsdLayouts({ modeIds = [], current = null, videoSystem = null, displayPort = null, osdFeature = null }) {
    const findings = [];
    const result = (action, grid = null, writes = []) => ({ action, grid, writes, findings });
    if (!ALT_IDS.some((id) => modeIds.includes(id))) {
        return result('none');
    }
    if (current === OSD_NONE) {
        findings.push(info('NO_OSD', 'The flight controller has no OSD: the OSD layouts ALT 1-3 are not filled'));
        return result('none');
    }
    if (!readable(current)) {
        findings.push(info('UNREAD', 'The OSD layouts of the flight controller are not read: ALT 1-3 are not filled'));
        return result('none');
    }
    const layout0 = current.layouts[0];
    const multiFunction = modeIds.includes(BOX.MULTI_FUNCTION)
        && !(OSD_ITEM.MULTI_FUNCTION < current.itemCount && (layout0[OSD_ITEM.MULTI_FUNCTION] & OSD_VISIBLE_FLAG));
    const finish = (action, grid = null, writes = []) => {
        if (multiFunction) {
            const there = action === 'write' || action === 'done';
            findings.push(there
                ? info('MULTI_FUNCTION', `MULTI FUNCTION only works while the OSD shows its element; layout 0 does not, ALT 1-3 (${OSD_KNOB}) do`, [OSD_KNOB])
                : info('MULTI_FUNCTION_ADD', 'MULTI FUNCTION only works while the OSD shows its element; layout 0 does not'));
        }
        return result(action, grid, writes);
    };
    if (osdFeature === false) {
        findings.push(info('OSD_OFF', 'The OSD feature is off: the OSD layouts ALT 1-3 are not filled'));
        return finish('none');
    }
    const layouts = altLayouts(current);
    const named = typeof videoSystem === 'string' && Object.prototype.hasOwnProperty.call(OSD_GRIDS, videoSystem) ? OSD_GRIDS[videoSystem] : null;
    // A video system the ports do not allow is not the one the OSD will have: the OSD tab replaces it on opening
    // (tabs/osd.js OSD.GUI.updateVideoMode: HDZERO with MSP DisplayPort, AUTO without) and saves that
    const wrongKind = named !== null && typeof displayPort === 'boolean'
        && !(displayPort ? MSP_DISPLAYPORT_VIDEO_SYSTEMS : ANALOG_VIDEO_SYSTEMS).includes(videoSystem);
    const grid = named && !wrongKind ? { name: videoSystem, ...named } : null;
    const shown = layouts.flatMap((layout) => current.layouts[layout].map((word, item) => ({ layout, item, word }))
        .filter(({ word }) => word & OSD_VISIBLE_FLAG));
    if (shown.length) {
        const writes = grid ? osdScreenWrites(grid, current) : null;
        if (writes && sameWrites(shown, writes)) {
            findings.push(info('DONE', 'The OSD layouts ALT 1-3 already hold the screens of the wizard'));
            return finish('done', grid);
        }
        // The wizard's own screens for another grid: written again. An element that does not fit this grid is hidden instead
        // of left at its old place.
        const own = Object.values(OSD_GRIDS).find((other) => sameWrites(shown, osdScreenWrites(other, current)));
        if (writes && own) {
            const hide = shown.filter((s) => !writes.some((w) => w.layout === s.layout && w.item === s.item))
                .map((s) => ({ layout: s.layout, item: s.item, word: s.word & ~OSD_VISIBLE_FLAG }));
            const size = `${own.cols} x ${own.rows}`;
            findings.push(info('REWRITE', `The OSD layouts ALT 1-3 hold the screens of the wizard for a screen of ${size}: they are written again for ${grid.name}`, [size, grid.name]));
            return finish('write', grid, writes.concat(hide));
        }
        findings.push(info('CONFIGURED', 'The OSD layouts ALT 1-3 are already set up on the flight controller and stay as they are'));
        return finish('configured', grid);
    }
    if (!layouts.length) {
        findings.push(info('NO_OSD', 'The flight controller has no OSD layouts ALT 1-3'));
        return finish('none');
    }
    if (wrongKind) {
        findings.push(displayPort
            ? info('VIDEO_NEEDS_HD', `The OSD goes out over MSP DisplayPort, but the video system ${videoSystem} is analog: choose the HD system of the goggles in the wizard`, [videoSystem])
            : info('VIDEO_NEEDS_ANALOG', `No port runs MSP DisplayPort, but the video system ${videoSystem} is an HD one: choose AUTO, PAL or NTSC in the wizard`, [videoSystem]));
        return finish('none');
    }
    if (!grid) {
        const label = typeof videoSystem === 'string' && videoSystem ? videoSystem : '?';
        findings.push(info('VIDEO_UNKNOWN', `The video system ${label} is not known: the OSD layouts ALT 1-3 are not filled`, [label]));
        return finish('none');
    }
    return finish('write', grid, osdScreenWrites(grid, current));
}

// MSP2_INAV_OSD_LAYOUTS: without payload the counts, with [layout] its position words (fc/fc_msp.c:4851-4877)
export function decodeOsdLayoutCounts(view) {
    if (!view || view.byteLength < 2) return null;
    return { layoutCount: view.getUint8(0), itemCount: view.getUint8(1) };
}

export function decodeOsdLayout(view, itemCount) {
    if (!view || view.byteLength < itemCount * 2) return null;
    return Array.from({ length: itemCount }, (_, i) => view.getUint16(i * 2, true));
}

export function osdLayoutsWritten(writes, readBack) {
    return Boolean(readBack) && Array.isArray(readBack.layouts)
        && writes.every((w) => Array.isArray(readBack.layouts[w.layout]) && readBack.layouts[w.layout][w.item] === w.word);
}
