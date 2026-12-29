#!/usr/bin/env node
/**
 * Regression tests for safehome elevation display and altitude validation in
 * tabs/mission_control.js.
 *
 * The #safehomeElevation span is rendered with a unit suffix ("412 m") and used
 * to stay stale when switching to a safehome that already had a cached
 * elevation. Parsing it back with Number() produced NaN, which silently
 * disabled both checkApproachAltitude and checkLandingAltitude.
 *
 * These tests parse the real handlers and helpers directly out of
 * tabs/mission_control.js so reverting the fix makes them fail.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';

const source = readFileSync(
    process.env.MISSION_CONTROL_SOURCE || new URL('../tabs/mission_control.js', import.meta.url),
    'utf8',
);
const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });

function sliceNode(node) {
    return source.slice(node.start, node.end);
}

function findNode(predicate) {
    let found = null;
    function visit(node) {
        if (!node || typeof node !== 'object' || found) return;
        if (predicate(node)) {
            found = node;
            return;
        }
        for (const value of Object.values(node)) {
            if (Array.isArray(value)) value.forEach(visit);
            else if (value && typeof value === 'object') visit(value);
        }
    }
    visit(ast);
    return found;
}

function isJQuerySelector(node, selector) {
    return (
        node?.type === 'CallExpression' &&
        node.callee?.type === 'Identifier' &&
        node.callee.name === '$' &&
        node.arguments?.[0]?.type === 'Literal' &&
        node.arguments[0].value === selector
    );
}

function findOnChangeHandler(selector) {
    const call = findNode(
        node =>
            node.type === 'CallExpression' &&
            node.callee?.type === 'MemberExpression' &&
            isJQuerySelector(node.callee.object, selector) &&
            node.callee.property?.type === 'Identifier' &&
            node.callee.property.name === 'on' &&
            node.arguments?.[0]?.value === 'change' &&
            node.arguments?.length >= 2,
    );
    assert.ok(call, `Could not find ${selector} change handler in tabs/mission_control.js`);
    return sliceNode(call.arguments[1]);
}

const maxNegLandAltNode = findNode(
    node =>
        node.type === 'VariableDeclaration' &&
        node.declarations.some(d => d.id?.name === 'MAX_NEG_FW_LAND_ALT'),
);
const checkApproachNode = findNode(
    node => node.type === 'FunctionDeclaration' && node.id?.name === 'checkApproachAltitude',
);
const checkLandingNode = findNode(
    node => node.type === 'FunctionDeclaration' && node.id?.name === 'checkLandingAltitude',
);
const elevationRefreshIfNode = findNode(
    node =>
        node.type === 'IfStatement' &&
        sliceNode(node.test).trim() === 'selectedFwApproachSh.getElevation() == 0',
);

assert.ok(maxNegLandAltNode, 'Could not find MAX_NEG_FW_LAND_ALT');
assert.ok(checkApproachNode, 'Could not find checkApproachAltitude');
assert.ok(checkLandingNode, 'Could not find checkLandingAltitude');
assert.ok(elevationRefreshIfNode, 'Could not find safehome elevation refresh branch');

const approachHandlerSrc = findOnChangeHandler('#safehomeApproachAlt');
const landHandlerSrc = findOnChangeHandler('#safehomeLandAlt');

function createHarness({
    elevationCm = 41200,
    elevationDomText = '412 m',
    seaLevelRef = true,
    approachAltCm = 50000,
    landAltCm = 41500,
} = {}) {
    let approachAlt = approachAltCm;
    let landAlt = landAltCm;
    const savedApproach = [];
    const savedLand = [];
    const alerts = [];
    const inputs = {
        '#safehomeApproachAlt': String(approachAltCm / 100),
        '#safehomeLandAlt': String(landAltCm / 100),
    };
    const texts = {
        '#safehomeElevation': elevationDomText,
        '#safehomeApproachAltM': `${approachAltCm / 100} m`,
        '#safehomeLandAltM': `${landAltCm / 100} m`,
    };
    let elevationFetchCalls = 0;

    const selectedFwApproachSh = {
        getElevation: () => elevationCm,
        setElevation: val => { elevationCm = val; },
        getElevationFromServer: async () => {
            elevationFetchCalls++;
            return elevationCm / 100;
        },
        getApproachAltAsl: () => approachAlt,
        setApproachAltAsl: val => {
            approachAlt = val;
            savedApproach.push(val);
        },
        getLandAltAsl: () => landAlt,
        setLandAltAsl: val => {
            landAlt = val;
            savedLand.push(val);
        },
    };

    const $ = selector => {
        if (selector && typeof selector === 'object' && 'value' in selector) {
            return { val: () => selector.value };
        }
        return {
            text: (...args) => {
                if (args.length === 0) return texts[selector];
                texts[selector] = args[0];
            },
            val: (...args) => {
                if (args.length === 0) return inputs[selector];
                inputs[selector] = args[0];
            },
            prop: name => {
                if (selector === '#safehomeSeaLevelRef' && name === 'checked') {
                    return seaLevelRef;
                }
                return false;
            },
        };
    };

    const ctx = vm.createContext({
        $,
        selectedFwApproachSh,
        selectedSafehome: { getLonMap: () => 0, getLatMap: () => 0 },
        globalSettings: {},
        dialog: { alert: message => alerts.push(message) },
        i18n: { getMessage: key => key },
        MISSION_UNIT_ALT: 'alt',
        parseFieldValue: raw => {
            const num = Number(raw);
            return Number.isFinite(num) ? num : null;
        },
        altitudeToDisplay: cm => cm / 100,
        altitudeReadout: cm => `${cm / 100} m`,
        cleanSafehomeLayers: () => {},
        renderSafehomesOnMap: () => {},
        renderHomeTable: () => {},
    });

    vm.runInContext(
        `${sliceNode(maxNegLandAltNode)}\n${sliceNode(checkApproachNode)}\n${sliceNode(checkLandingNode)}`,
        ctx,
    );

    const onApproachChange = vm.runInContext(`(${approachHandlerSrc})`, ctx);
    const onLandChange = vm.runInContext(`(${landHandlerSrc})`, ctx);
    const refreshElevation = vm.runInContext(
        `(() => { ${sliceNode(elevationRefreshIfNode)} })`,
        ctx,
    );

    return {
        onApproachChange: value => onApproachChange({ currentTarget: { value } }),
        onLandChange: value => onLandChange({ currentTarget: { value } }),
        refreshElevation,
        savedApproach,
        savedLand,
        alerts,
        inputs,
        texts,
        getElevationFetchCalls: () => elevationFetchCalls,
        maxNegLandAlt: ctx.MAX_NEG_FW_LAND_ALT,
    };
}

describe('safehome approach and landing altitude handlers', () => {

    test('rejects approach altitude below ground and does not save it', () => {
        const h = createHarness({
            elevationCm: 41200,
            elevationDomText: '412 m',
            seaLevelRef: true,
            approachAltCm: 50000,
        });

        // 100 m ASL is 312 m below the 412 m safehome elevation
        h.onApproachChange(10000);

        assert.deepEqual(h.savedApproach, []);
        assert.deepEqual(h.alerts, ['MissionPlannerAltitudeChangeReset']);
        assert.equal(h.inputs['#safehomeApproachAlt'], 500);
    });

    test('accepts approach altitude above ground', () => {
        const h = createHarness({
            elevationCm: 41200,
            elevationDomText: '412 m',
            seaLevelRef: true,
            approachAltCm: 50000,
        });

        h.onApproachChange(52000);

        assert.deepEqual(h.savedApproach, [52000]);
        assert.deepEqual(h.alerts, []);
        assert.equal(h.texts['#safehomeApproachAltM'], '520 m');
    });

    test('rejects landing altitude below allowed margin and does not save it', () => {
        const h = createHarness({
            elevationCm: 41200,
            elevationDomText: '412 m',
            seaLevelRef: true,
            landAltCm: 41500,
        });

        // More than MAX_NEG_FW_LAND_ALT below 41200 cm ground
        h.onLandChange(41200 + h.maxNegLandAlt - 100);

        assert.deepEqual(h.savedLand, []);
        assert.deepEqual(h.alerts, ['MissionPlannerFwLAndingAltitudeChangeReset']);
        assert.equal(h.inputs['#safehomeLandAlt'], 415);
    });

    test('accepts landing altitude within allowed negative margin', () => {
        const h = createHarness({
            elevationCm: 41200,
            elevationDomText: '412 m',
            seaLevelRef: true,
            landAltCm: 41500,
        });

        const allowed = 41200 + h.maxNegLandAlt + 500;
        h.onLandChange(allowed);

        assert.deepEqual(h.savedLand, [allowed]);
        assert.deepEqual(h.alerts, []);
        assert.equal(h.texts['#safehomeLandAltM'], `${allowed / 100} m`);
    });

    test('ignores stale #safehomeElevation DOM text and validates against model elevation', () => {
        const h = createHarness({
            elevationCm: 41200,
            elevationDomText: '50 m', // stale label from another safehome
            seaLevelRef: true,
            approachAltCm: 50000,
        });

        // 100 m ASL is above the stale 50 m label, but below the real 412 m elevation
        h.onApproachChange(10000);

        assert.deepEqual(h.savedApproach, []);
        assert.deepEqual(h.alerts, ['MissionPlannerAltitudeChangeReset']);
    });

    test('treats NaN elevation from a failed lookup as sea level (0)', () => {
        const h = createHarness({
            elevationCm: NaN,
            elevationDomText: 'NaN m',
            seaLevelRef: true,
            approachAltCm: 5000,
        });

        h.onApproachChange(-100);

        assert.deepEqual(h.savedApproach, []);
        assert.deepEqual(h.alerts, ['MissionPlannerAltitudeChangeReset']);
    });

    test('sea level reference off ignores ground elevation', () => {
        const h = createHarness({
            elevationCm: 41200,
            elevationDomText: '412 m',
            seaLevelRef: false,
            approachAltCm: 5000,
        });

        h.onApproachChange(10000);

        assert.deepEqual(h.savedApproach, [10000]);
        assert.deepEqual(h.alerts, []);
    });

    test('refreshes #safehomeElevation when switching to a safehome with cached elevation', () => {
        const h = createHarness({
            elevationCm: 41200,
            elevationDomText: '50 m', // stale label from previously selected safehome
        });

        h.refreshElevation();

        assert.equal(h.getElevationFetchCalls(), 0);
        assert.equal(h.texts['#safehomeElevation'], '412 m');
    });
});
