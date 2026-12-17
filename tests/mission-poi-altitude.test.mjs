import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { toDisplayUnits, toFieldText } from '../js/unitConversion.js';
import { globalSettings, UnitType } from '../js/globalSettings.js';

// A SET_POI's altitude is never flown, so the planner neither shows nor changes it. These run
// the production functions from tabs/mission_control.js unchanged, the way
// mission-defaults-safety.test.mjs does.
const source = readFileSync(process.env.MISSION_CONTROL_SOURCE || new URL('../tabs/mission_control.js', import.meta.url), 'utf8');
const wanted = new Set(['altitudeFlown', 'endsBelowGround', 'wpListLabel', 'convertCentimetersToMeters',
    'altitudeToDisplay', 'settleDraggedWaypoint', 'waypointPositionKey', 'settleLandingApproach', 'collectionChangedSince']);
const functions = [];
function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'FunctionDeclaration' && wanted.has(node.id.name)) functions.push(source.slice(node.start, node.end));
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === 'object') visit(value);
    }
}
visit(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }));

const WPTYPE = { WAYPOINT: 1, POSHOLD_UNLIM: 2, POSHOLD_TIME: 3, RTH: 4, SET_POI: 5, JUMP: 6, SET_HEAD: 7, LAND: 8 };

function waypoint(action, alt, p3 = 0) {
    const data = { Number: 0, LayerNumber: 2, Action: action, Alt: alt, P1: 0, P2: 0, P3: p3, LatMap: 47, LonMap: 8, MultiMissionIdx: 0 };
    const wp = { getElevation: async () => 250 };
    for (const key of Object.keys(data)) {
        wp['get' + key] = () => data[key];
        wp['set' + key] = value => { data[key] = value; };
    }
    return wp;
}

function setup(extra = {}) {
    const ctx = vm.createContext({
        toDisplayUnits, toFieldText, MISSION_UNIT_ALT: 'cm', MWNP: { WPTYPE, P3: { ALT_TYPE: 0 } },
        missionControlTab: { isBitSet: (value, bit) => !!(value & (1 << bit)) },
        globalSettings: {}, pendingWaypointDrags: new WeakMap(), groundBeforeDragCm: Promise.resolve(20000),
        // Raises anything below the ground to 100 m above it, so a call shows up as a change.
        checkAltElevSanity: (_, alt, elevationM) => Math.max(alt, elevationM * 100 + 10000),
        rememberTerrain() {}, renderWaypointSelect() {}, plotElevation() {}, syncEditPanelWithSelection() {},
        refreshGroundClearanceDisplay() {}, $: () => ({ text() {} }), console: { warn() {} },
        mission: { items: [], get() { return this.items; }, updateWaypoint() {} }, selectedMarker: null,
        locationLifecycleId: 1, missionControlLocationLifecycleId: 1, FC: { FW_APPROACH: { get: () => [] }, SAFEHOMES: { getMaxSafehomeCount: () => 0 } },
        ...extra,
    });
    vm.runInContext(functions.join('\n'), ctx);
    return ctx;
}

describe('altitudeFlown', () => {
    test('the four types that fly to an altitude of their own', () => {
        const ctx = setup();
        for (const type of [WPTYPE.WAYPOINT, WPTYPE.POSHOLD_UNLIM, WPTYPE.POSHOLD_TIME, WPTYPE.LAND]) {
            assert.equal(ctx.altitudeFlown(type), true, `type ${type}`);
            assert.equal(ctx.altitudeFlown(String(type)), true, `type '${type}'`);
        }
    });

    test('a point of interest and the option rows do not', () => {
        const ctx = setup();
        for (const type of [WPTYPE.SET_POI, WPTYPE.RTH, WPTYPE.JUMP, WPTYPE.SET_HEAD, 0, 99]) {
            assert.equal(ctx.altitudeFlown(type), false, `type ${type}`);
        }
    });
});

describe('a SET_POI altitude', () => {
    test('is never judged below the ground', () => {
        const ctx = setup();
        // 10 m below home on a relative datum, and 100 m below the terrain on sea level.
        const plan = { terrainCm: [50000], homeCm: 20000 };
        assert.equal(ctx.endsBelowGround(waypoint(WPTYPE.SET_POI, -1000), 0, plan), false);
        assert.equal(ctx.endsBelowGround(waypoint(WPTYPE.WAYPOINT, -1000), 0, plan), true);
        assert.equal(ctx.endsBelowGround(waypoint(WPTYPE.SET_POI, 40000, 1), 0, plan), false);
        assert.equal(ctx.endsBelowGround(waypoint(WPTYPE.WAYPOINT, 40000, 1), 0, plan), true);
    });

    test('is not shown in the waypoint selector, in any unit system', () => {
        for (const units of [UnitType.none, UnitType.metric, UnitType.imperial]) {
            globalSettings.unitType = units;
            const ctx = setup();
            assert.equal(ctx.wpListLabel(waypoint(WPTYPE.SET_POI, 5000)), '3 · POI');
            assert.match(ctx.wpListLabel(waypoint(WPTYPE.WAYPOINT, 5000)), /^3 · Waypoint · \d/);
        }
    });

    test('is kept as stored when the point is dragged, not moved with the ground or raised', async () => {
        const ctx = setup();
        const poi = waypoint(WPTYPE.SET_POI, 0, 1);
        ctx.mission.items = [poi];
        await ctx.settleDraggedWaypoint(poi, false);
        assert.equal(poi.getAlt(), 0);

        const wp = waypoint(WPTYPE.WAYPOINT, 0, 1);
        ctx.mission.items = [wp];
        await ctx.settleDraggedWaypoint(wp, false);
        assert.notEqual(wp.getAlt(), 0);
    });
});
