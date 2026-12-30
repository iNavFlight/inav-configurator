#!/usr/bin/env node
/**
 * Modes tab: Camber (Thermal / Neutral / Speed) and Butterfly rows on the trigger logic
 * conditions of the Servo Wizard (js/gliderTriggers.js). Expected values are written by hand
 * from the logic conditions the Servo Wizard writes (js/servoWizardGenerator.js) and the firmware, inav
 * maintenance-10.x:
 *   operations   GREATER_THAN 2, LOWER_THAN 3, AND 7, NOR 11   logic_condition.h:34-35, :39, :43
 *   operands     VALUE 0, RC_CHANNEL 1, LC 4                   logic_condition.h:100-104
 *   comparisons  strict (A > B, A < B)                          logic_condition.c:122-128
 *   empty slot   enabled 0, activator -1, all else 0            logic_condition.c:71-88
 *   MSP write    index u8, enabled u8, activator u8, op u8, A type u8, A value u32,
 *                B type u8, B value u32, flags u8              fc_msp.c:2643-2653
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    LC_OP, LC_OPERAND, rolesFromBuild, SERVO_WIZARD_BUILDS_KEY, readTriggers, withoutFailsafeGate, butterflyForm, camberZone, butterflyActive,
    validateTriggers, planTriggerWrites, findFreeSlots, encodeLogicConditionWrite, verifyWrites, runTriggerSave,
    withTimeout, sameReading, CAMBER_MIN_GAP, CAMBER_BOXES, CAMBER_BOX_HANDLES, camberBoxRanges, moveCamberLimit, liveState,
    SERVO_INPUT_FLAPS, hasFlapRules, camberDisplay,
} from '../js/gliderTriggers.js';
import { readFileSync } from 'node:fs';
import { readPerFc } from '../js/fcIdentity.js';

const EMPTY = { enabled: 0, activatorId: -1, operation: 0, operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 };
// "RC channel ch > v" / "< v", as the Servo Wizard writes them (js/servoWizardGenerator.js:863 ff.)
const GT = (ch, v) => ({ enabled: 1, activatorId: -1, operation: 2, operandAType: 1, operandAValue: ch, operandBType: 0, operandBValue: v, flags: 0 });
const LT = (ch, v) => ({ enabled: 1, activatorId: -1, operation: 3, operandAType: 1, operandAValue: ch, operandBType: 0, operandBValue: v, flags: 0 });
const AND = (a, b) => ({ enabled: 1, activatorId: -1, operation: 7, operandAType: 4, operandAValue: a, operandBType: 4, operandBValue: b, flags: 0 });
const NOR = (a, b) => ({ enabled: 1, activatorId: -1, operation: 11, operandAType: 4, operandAValue: a, operandBType: 4, operandBValue: b, flags: 0 });
const TRUE_LC = { enabled: 1, activatorId: -1, operation: 0, operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 };
// Failsafe gate: NOT (12) of flight operand (type 2) 24 = IS_FAILSAFE (logic_condition.h:44, :102, :136)
const GATE = { enabled: 1, activatorId: -1, operation: 12, operandAType: 2, operandAValue: 24, operandBType: 0, operandBValue: 0, flags: 0 };
// The same condition with an activator
const ACT = (c, a) => ({ ...c, activatorId: a });

const ROLES = { camberSpeed: 4, camberThermal: 5, camberMid: 6, butterfly: 7 };

// A Servo Wizard build as delivered: camber on CH8 (1333 / 1666), butterfly on CH9 (> 1666);
// butterfly without failsafe gate (as an older Servo Wizard build has it)
function fcWithBuild(over = {}) {
    const lc = Array.from({ length: 64 }, () => ({ ...EMPTY }));
    lc[4] = GT(8, 1666);
    lc[5] = LT(8, 1333);
    lc[6] = NOR(4, 5);
    lc[7] = GT(9, 1666);
    Object.entries(over).forEach(([i, c]) => { lc[Number(i)] = c; });
    return lc;
}

// The same after a Save of this tab: gate in slot 0 (lowest free), the camber comparisons and the
// butterfly role gated by it; camberMid (6) stays as the Servo Wizard wrote it
function fcGated(over = {}) {
    return fcWithBuild({ 0: GATE, 4: ACT(GT(8, 1666), 0), 5: ACT(LT(8, 1333), 0), 7: ACT(GT(9, 1666), 0), ...over });
}

describe('firmware numbers', () => {
    test('operations and operand types', () => {
        assert.equal(LC_OP.GREATER_THAN, 2);
        assert.equal(LC_OP.LOWER_THAN, 3);
        assert.equal(LC_OP.AND, 7);
        assert.equal(LC_OPERAND.VALUE, 0);
        assert.equal(LC_OPERAND.RC_CHANNEL, 1);
        assert.equal(LC_OPERAND.LC, 4);
    });
    test('MSP write payload of "CH9 > 1666" in slot 7', () => {
        // 1666 = 0x0682; activator -1 as u8 = 255
        assert.deepEqual(encodeLogicConditionWrite(7, GT(9, 1666)), [7, 1, 255, 2, 1, 9, 0, 0, 0, 0, 0x82, 0x06, 0, 0, 0]);
        assert.deepEqual(encodeLogicConditionWrite(12, EMPTY), [12, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert.deepEqual(encodeLogicConditionWrite(7, AND(10, 11)), [7, 1, 255, 7, 4, 10, 0, 0, 0, 4, 11, 0, 0, 0, 0]);
    });
    test('MSP write payload of the failsafe gate in slot 3, and of the gated role', () => {
        // NOT = 12, operand A type FLIGHT = 2, value 24 = IS_FAILSAFE, B value 0
        assert.deepEqual(encodeLogicConditionWrite(3, GATE), [3, 1, 255, 12, 2, 24, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        // activator 3 instead of 255
        assert.deepEqual(encodeLogicConditionWrite(7, ACT(GT(9, 1666), 3)), [7, 1, 3, 2, 1, 9, 0, 0, 0, 0, 0x82, 0x06, 0, 0, 0]);
    });
});

describe('store', () => {
    const fc = (uid) => ({ CONFIG: { boardIdentifier: 'MATEKF405', uid } });
    const builds = { 'MATEKF405-1-2-3': { build: {}, result: { lcRoles: ROLES } } };
    const store = { get: (name, fallback) => (name === SERVO_WIZARD_BUILDS_KEY ? builds : fallback) };
    const roles = (uid) => rolesFromBuild(readPerFc(store, SERVO_WIZARD_BUILDS_KEY, fc(uid)));
    test('roles of this FC only, none without a unique ID', () => {
        assert.deepEqual(roles([1, 2, 3]), ROLES);
        assert.equal(roles([9, 9, 9]), null);       // another FC
        assert.equal(roles([0, 0, 0]), null);       // unique ID not read
        assert.equal(roles(undefined), null);
    });
    test('build without roles', () => {
        assert.equal(rolesFromBuild(null), null);
        assert.equal(rolesFromBuild({ result: null }), null);
        assert.equal(rolesFromBuild({ result: {} }), null);
        assert.deepEqual(rolesFromBuild({ result: { lcRoles: { butterfly: 3 } } }), { butterfly: 3 });
    });
});

describe('reading the FC', () => {
    test('the build as delivered (no gate yet)', () => {
        const r = readTriggers(fcWithBuild(), ROLES);
        assert.deepEqual(r.camber, { ok: true, channel: 8, thermal: 1333, speed: 1666, gate: null, ungated: true });
        assert.deepEqual(r.butterfly, { ok: true, channel: 9, low: 1666, high: 2100, helpers: null, gate: null });
    });
    test('withoutFailsafeGate: until the first Save', () => {
        assert.equal(withoutFailsafeGate(readTriggers(fcWithBuild(), ROLES)), true);
        assert.equal(withoutFailsafeGate(readTriggers(fcGated(), ROLES)), false);
        assert.equal(withoutFailsafeGate({ camber: null, butterfly: { ok: false } }), false);
    });
    test('one gate for all three roles', () => {
        const r = readTriggers(fcGated(), ROLES);
        assert.deepEqual(r.camber, { ok: true, channel: 8, thermal: 1333, speed: 1666, gate: 0, ungated: false });
        assert.equal(r.butterfly.gate, 0);
    });
    test('camber half gated (a save cut short): gate known, still ungated', () => {
        const r = readTriggers(fcGated({ 5: LT(8, 1333) }), ROLES);
        assert.deepEqual(r.camber, { ok: true, channel: 8, thermal: 1333, speed: 1666, gate: 0, ungated: true });
    });
    test('(a) different gates: camber not this tab\'s form', () => {
        // thermal and speed on two gates
        assert.deepEqual(readTriggers(fcGated({ 1: GATE, 5: ACT(LT(8, 1333), 1) }), ROLES).camber, { ok: false, code: 'FORM', index: 4 });
        // camber on gate 1, butterfly on gate 0: camber FORM, butterfly stays
        const r = readTriggers(fcGated({ 1: GATE, 4: ACT(GT(8, 1666), 1), 5: ACT(LT(8, 1333), 1) }), ROLES);
        assert.deepEqual(r.camber, { ok: false, code: 'FORM', index: 4 });
        assert.equal(r.butterfly.ok, true);
        // camber on a comparison as activator
        assert.deepEqual(readTriggers(fcWithBuild({ 5: ACT(LT(8, 1333), 20), 20: GT(10, 1500) }), ROLES).camber, { ok: false, code: 'FORM', index: 5 });
    });
    test('butterfly gated by the failsafe gate', () => {
        assert.deepEqual(readTriggers(fcGated(), ROLES).butterfly, { ok: true, channel: 9, low: 1666, high: 2100, helpers: null, gate: 0 });
    });
    test('butterfly as LOWER_THAN: range from 900', () => {
        assert.deepEqual(readTriggers(fcWithBuild({ 7: LT(9, 1333) }), ROLES).butterfly, { ok: true, channel: 9, low: 900, high: 1333, helpers: null, gate: null });
        assert.deepEqual(readTriggers(fcGated({ 7: ACT(LT(9, 1333), 0) }), ROLES).butterfly, { ok: true, channel: 9, low: 900, high: 1333, helpers: null, gate: 0 });
    });
    test('butterfly as AND of two helpers, either operand order, with and without gate', () => {
        const fc = fcWithBuild({ 7: AND(10, 11), 10: GT(9, 1300), 11: LT(9, 1700) });
        assert.deepEqual(readTriggers(fc, ROLES).butterfly, { ok: true, channel: 9, low: 1300, high: 1700, helpers: { gt: 10, lt: 11 }, gate: null });
        fc[7] = AND(11, 10);
        assert.deepEqual(readTriggers(fc, ROLES).butterfly, { ok: true, channel: 9, low: 1300, high: 1700, helpers: { gt: 10, lt: 11 }, gate: null });
        fc[0] = GATE;
        fc[7] = ACT(AND(10, 11), 0);
        assert.deepEqual(readTriggers(fc, ROLES).butterfly, { ok: true, channel: 9, low: 1300, high: 1700, helpers: { gt: 10, lt: 11 }, gate: 0 });
    });
    test('(a) a foreign activator on the butterfly role', () => {
        // activator pointing at a comparison, at a role, at a gate-like condition with a latch, out of range
        assert.deepEqual(readTriggers(fcWithBuild({ 7: ACT(GT(9, 1666), 20), 20: GT(10, 1500) }), ROLES).butterfly, { ok: false, code: 'FORM', index: 7 });
        assert.equal(readTriggers(fcWithBuild({ 7: ACT(GT(9, 1666), 4) }), ROLES).butterfly.code, 'FORM');
        assert.equal(readTriggers(fcWithBuild({ 7: ACT(GT(9, 1666), 0), 0: { ...GATE, flags: 1 } }), ROLES).butterfly.code, 'FORM');
        assert.equal(readTriggers(fcWithBuild({ 7: ACT(GT(9, 1666), 0), 0: { ...GATE, operandAValue: 17 } }), ROLES).butterfly.code, 'FORM');
        assert.equal(readTriggers(fcWithBuild({ 7: ACT(GT(9, 1666), 0), 0: { ...GATE, enabled: 0 } }), ROLES).butterfly.code, 'FORM');
        assert.equal(readTriggers(fcWithBuild({ 7: ACT(GT(9, 1666), 70) }), ROLES).butterfly.code, 'FORM');
        // a role slot is never the gate, even with the gate's content (camberMid slot 6 here)
        assert.equal(readTriggers(fcWithBuild({ 6: GATE, 7: ACT(GT(9, 1666), 6) }), ROLES).butterfly.code, 'FORM');
        // a helper of the middle range with an activator is not one of this tab's
        assert.equal(readTriggers(fcGated({ 7: ACT(AND(10, 11), 0), 10: ACT(GT(9, 1300), 0), 11: LT(9, 1700) }), ROLES).butterfly.code, 'FORM');
    });
    test('only the roles the store has', () => {
        const r = readTriggers(fcWithBuild(), { butterfly: 7 });
        assert.equal(r.camber, null);
        assert.equal(r.butterfly.ok, true);
    });

    // Fault case (a): the store has roles, the FC does not hold the expected form
    test('(a) role emptied (another FC with the same key, or cleared in the Programming tab)', () => {
        assert.deepEqual(readTriggers(fcWithBuild({ 5: { ...EMPTY } }), ROLES).camber, { ok: false, code: 'ROLE_EMPTY', index: 5 });
        assert.deepEqual(readTriggers(fcWithBuild({ 7: { ...GT(9, 1666), enabled: 0 } }), ROLES).butterfly, { ok: false, code: 'ROLE_EMPTY', index: 7 });
    });
    test('(a) changed in the Programming tab', () => {
        // speed made HIGH (6)
        assert.deepEqual(readTriggers(fcWithBuild({ 4: { ...GT(8, 1666), operation: 6 } }), ROLES).camber, { ok: false, code: 'FORM', index: 4 });
        // thermal on another channel than speed
        assert.deepEqual(readTriggers(fcWithBuild({ 5: LT(10, 1333) }), ROLES).camber, { ok: false, code: 'CHANNELS_DIFFER' });
        // thresholds crossed: thermal 1700, speed 1600
        assert.deepEqual(readTriggers(fcWithBuild({ 4: GT(8, 1600), 5: LT(8, 1700) }), ROLES).camber, { ok: false, code: 'THRESHOLDS' });
        // an activator or a latch makes it something else
        assert.equal(readTriggers(fcWithBuild({ 7: { ...GT(9, 1666), flags: 1 } }), ROLES).butterfly.code, 'FORM');
        assert.equal(readTriggers(fcWithBuild({ 4: { ...GT(8, 1666), activatorId: 2 } }), ROLES).camber.code, 'FORM');
        // stick channel instead of an AUX channel
        assert.equal(readTriggers(fcWithBuild({ 7: GT(3, 1666) }), ROLES).butterfly.code, 'FORM');
        // operand B not a value
        assert.equal(readTriggers(fcWithBuild({ 7: { ...GT(9, 1666), operandBType: 1 } }), ROLES).butterfly.code, 'FORM');
        // AND pointing at a role, or at one helper of the wrong kind
        assert.equal(readTriggers(fcWithBuild({ 7: AND(4, 5) }), ROLES).butterfly.code, 'FORM');
        assert.equal(readTriggers(fcWithBuild({ 7: AND(10, 11), 10: GT(9, 1300), 11: GT(9, 1700) }), ROLES).butterfly.code, 'FORM');
        assert.equal(readTriggers(fcWithBuild({ 7: AND(10, 11), 10: GT(9, 1300), 11: LT(12, 1700) }), ROLES).butterfly.code, 'CHANNELS_DIFFER');
        assert.equal(readTriggers(fcWithBuild({ 7: AND(10, 11), 10: GT(9, 1700), 11: LT(9, 1300) }), ROLES).butterfly.code, 'THRESHOLDS');
    });
    test('(a) roles that cannot be right', () => {
        assert.equal(readTriggers(fcWithBuild(), { ...ROLES, camberSpeed: 70 }).camber.code, 'ROLE_INVALID');
        assert.equal(readTriggers(fcWithBuild(), { ...ROLES, butterfly: 4 }).butterfly.code, 'ROLE_INVALID');
        assert.equal(readTriggers(fcWithBuild(), { camberSpeed: 4 }).camber.code, 'ROLE_INVALID');
    });
    test('(a) incomplete read: nothing at all', () => {
        assert.deepEqual(readTriggers(fcWithBuild().slice(0, 63), ROLES), { camber: null, butterfly: null });
        assert.deepEqual(readTriggers(fcWithBuild(), null), { camber: null, butterfly: null });
    });
});

describe('zones', () => {
    test('camber zones follow the strict comparisons', () => {
        assert.equal(camberZone(1332, 1333, 1666), 'thermal');
        assert.equal(camberZone(1333, 1333, 1666), 'neutral');
        assert.equal(camberZone(1666, 1333, 1666), 'neutral');
        assert.equal(camberZone(1667, 1333, 1666), 'speed');
        assert.equal(camberZone(0, 1333, 1666), null);
    });
    test('butterfly range, ends unbounded', () => {
        assert.equal(butterflyActive(1667, 1666, 2100), true);
        assert.equal(butterflyActive(1666, 1666, 2100), false);
        assert.equal(butterflyActive(2150, 1666, 2100), true);
        assert.equal(butterflyActive(1332, 900, 1333), true);
        assert.equal(butterflyActive(850, 900, 1333), true);
        assert.equal(butterflyActive(1333, 900, 1333), false);
        assert.equal(butterflyActive(1500, 1300, 1700), true);
        assert.equal(butterflyActive(1300, 1300, 1700), false);
        assert.equal(butterflyActive(1700, 1300, 1700), false);
    });
    test('butterfly form by range', () => {
        assert.equal(butterflyForm(1666, 2100), 'gt');
        assert.equal(butterflyForm(900, 1333), 'lt');
        assert.equal(butterflyForm(1300, 1700), 'and');
        assert.equal(butterflyForm(900, 2100), 'all');
    });
});

describe('camber as three mode boxes', () => {
    test('ranges of Speed, Neutral, Thermal from x and y', () => {
        assert.deepEqual(camberBoxRanges(1333, 1666), {
            speed: { start: 1666, end: 2100 },
            neutral: { start: 1333, end: 1666 },
            thermal: { start: 900, end: 1333 },
        });
        assert.deepEqual(CAMBER_BOXES, ['speed', 'neutral', 'thermal']);
    });
    test('each handle moves one shared limit', () => {
        assert.deepEqual(CAMBER_BOX_HANDLES, { speed: ['speed'], neutral: ['thermal', 'speed'], thermal: ['thermal'] });
    });
    test('moving a limit moves the neighbour box, the other limit keeps its exact value', () => {
        // Speed's lower handle to 1700: Neutral now 1333..1700, Thermal untouched
        assert.deepEqual(moveCamberLimit({ thermal: 1333, speed: 1666 }, 'speed', 1700), { thermal: 1333, speed: 1700 });
        assert.deepEqual(camberBoxRanges(1333, 1700).neutral, { start: 1333, end: 1700 });
        // Thermal's upper handle to 1250: Neutral now 1250..1666
        assert.deepEqual(moveCamberLimit({ thermal: 1333, speed: 1666 }, 'thermal', 1250), { thermal: 1250, speed: 1666 });
    });
    test('the neighbour stops at the 100 us neutral zone, the ends stay on the scale', () => {
        assert.deepEqual(moveCamberLimit({ thermal: 1333, speed: 1666 }, 'speed', 1350), { thermal: 1333, speed: 1433 });
        assert.deepEqual(moveCamberLimit({ thermal: 1333, speed: 1666 }, 'thermal', 1650), { thermal: 1566, speed: 1666 });
        assert.deepEqual(moveCamberLimit({ thermal: 1333, speed: 1666 }, 'speed', 2200), { thermal: 1333, speed: 2100 });
        assert.deepEqual(moveCamberLimit({ thermal: 1333, speed: 1666 }, 'thermal', 800), { thermal: 900, speed: 1666 });
        assert.deepEqual(moveCamberLimit({ thermal: 1333, speed: 1666 }, 'other', 1500), { thermal: 1333, speed: 1666 });
    });
    test('live state as for a mode: FC active, else in range, else off', () => {
        assert.equal(liveState(true, false), 'on');
        assert.equal(liveState(true, true), 'on');
        assert.equal(liveState(false, true), 'inRange');
        assert.equal(liveState(null, true), 'inRange');
        assert.equal(liveState(false, false), 'off');
        assert.equal(liveState(null, null), 'off');
    });
});

describe('validation', () => {
    const camber = { channel: 8, thermal: 1333, speed: 1666 };
    const butterfly = { channel: 9, low: 1666, high: 2100 };
    const codes = (f) => f.map((x) => `${x.level}:${x.code}`);

    test('the build as delivered passes', () => {
        assert.deepEqual(validateTriggers({ camber, butterfly, modes: [{ name: 'ARM', channel: 5 }], auxChannelCount: 12 }), []);
    });
    test('neutral zone at least 100 us', () => {
        assert.equal(CAMBER_MIN_GAP, 100);
        assert.deepEqual(codes(validateTriggers({ camber: { channel: 8, thermal: 1400, speed: 1475 }, auxChannelCount: 12 })), ['error:CAMBER_GAP']);
        assert.deepEqual(validateTriggers({ camber: { channel: 8, thermal: 1400, speed: 1500 }, auxChannelCount: 12 }), []);
    });
    test('empty zones at the ends only warn', () => {
        assert.deepEqual(codes(validateTriggers({ camber: { channel: 8, thermal: 900, speed: 2100 }, auxChannelCount: 12 })),
            ['warn:ZONE_EMPTY_THERMAL', 'warn:ZONE_EMPTY_SPEED']);
    });
    test('butterfly over the whole scale, or too narrow, blocks', () => {
        assert.deepEqual(codes(validateTriggers({ butterfly: { channel: 9, low: 900, high: 2100 }, auxChannelCount: 12 })), ['error:BUTTERFLY_ALL']);
        assert.deepEqual(codes(validateTriggers({ butterfly: { channel: 9, low: 1666, high: 1700 }, auxChannelCount: 12 })), ['error:BUTTERFLY_WIDTH']);
    });
    test('no channel chosen (auto detect) blocks', () => {
        assert.deepEqual(codes(validateTriggers({ camber: { ...camber, channel: null }, auxChannelCount: 12 })), ['error:CHANNEL_MISSING']);
    });
    // Fault case (e)
    test('(e) camber and butterfly on one channel block', () => {
        const f = validateTriggers({ camber, butterfly: { ...butterfly, channel: 8 }, auxChannelCount: 12 });
        assert.deepEqual(codes(f), ['error:SAME_CHANNEL']);
        assert.deepEqual(f[0].params, [8]);
    });
    test('(e) ARM on a trigger channel blocks, other modes warn', () => {
        const f = validateTriggers({ camber, butterfly, modes: [{ name: 'ARM', channel: 8 }, { name: 'ANGLE', channel: 9 }, { name: 'SOARING', channel: 9 }], auxChannelCount: 12 });
        assert.deepEqual(codes(f), ['error:ARM_CHANNEL', 'warn:MODE_CHANNEL']);
        assert.deepEqual(f[1].params, [9, 'ANGLE, SOARING']);
    });
    test('(e) core channels CH5-7 warn', () => {
        assert.deepEqual(codes(validateTriggers({ camber: { ...camber, channel: 6 }, auxChannelCount: 12 })), ['warn:CORE_CHANNEL']);
        assert.deepEqual(codes(validateTriggers({ butterfly: { ...butterfly, channel: 7 }, auxChannelCount: 12 })), ['warn:CORE_CHANNEL']);
        assert.deepEqual(validateTriggers({ butterfly: { ...butterfly, channel: 8 }, auxChannelCount: 12 }), []);
    });
    test('a channel the receiver does not deliver warns', () => {
        // 8 AUX channels = CH5..CH12
        assert.deepEqual(codes(validateTriggers({ butterfly: { ...butterfly, channel: 13 }, auxChannelCount: 8 })), ['warn:NOT_RECEIVED']);
        assert.deepEqual(validateTriggers({ butterfly: { ...butterfly, channel: 12 }, auxChannelCount: 8 }), []);
    });
});

describe('write list', () => {
    const read = (fc, roles = ROLES) => readTriggers(fc, roles);
    const unchanged = { camber: { channel: 8, thermal: 1333, speed: 1666 }, butterfly: { channel: 9, low: 1666, high: 2100 } };

    // Gated FC (gate in slot 0, role 7 activator 0): the gate is reused and never written again
    test('nothing changed: nothing written', () => {
        const fc = fcGated();
        assert.deepEqual(planTriggerWrites(fc, ROLES, read(fc), unchanged), { writes: [], problems: [], notes: [] });
    });
    test('one threshold: only that slot', () => {
        const fc = fcGated();
        const p = planTriggerWrites(fc, ROLES, read(fc), { ...unchanged, camber: { channel: 8, thermal: 1300, speed: 1666 } });
        assert.deepEqual(p.writes, [{ index: 5, condition: ACT(LT(8, 1300), 0) }]);
    });
    test('camber channel: both comparisons, camberMid never', () => {
        const fc = fcGated();
        const p = planTriggerWrites(fc, ROLES, read(fc), { ...unchanged, camber: { channel: 10, thermal: 1333, speed: 1666 } });
        assert.deepEqual(p.writes, [{ index: 5, condition: ACT(LT(10, 1333), 0) }, { index: 4, condition: ACT(GT(10, 1666), 0) }]);
    });
    test('butterfly from 900: role becomes LOWER_THAN, gate kept', () => {
        const fc = fcGated();
        const p = planTriggerWrites(fc, ROLES, read(fc), { ...unchanged, butterfly: { channel: 9, low: 900, high: 1333 } });
        assert.deepEqual(p.writes, [{ index: 7, condition: ACT(LT(9, 1333), 0) }]);
    });
    test('butterfly into the middle: two helpers in the lowest free slots, then the gated AND', () => {
        const fc = fcGated();
        const p = planTriggerWrites(fc, ROLES, read(fc), { ...unchanged, butterfly: { channel: 9, low: 1300, high: 1700 } });
        assert.deepEqual(p.writes, [
            { index: 1, condition: GT(9, 1300) },
            { index: 2, condition: LT(9, 1700) },
            { index: 7, condition: ACT(AND(1, 2), 0) },
        ]);
    });
    test('a free slot something refers to is not taken', () => {
        // slot 30 waits on slot 1 as its activator
        const fc = fcGated({ 30: { ...TRUE_LC, activatorId: 1 } });
        const p = planTriggerWrites(fc, ROLES, read(fc), { ...unchanged, butterfly: { channel: 9, low: 1300, high: 1700 } });
        assert.deepEqual(p.writes.map((w) => w.index), [2, 3, 7]);
        assert.deepEqual(findFreeSlots(fc, 3), [2, 3, 8]);
    });
    test('(b) no free slots for the helpers: problem, nothing written', () => {
        const fc = fcGated();
        for (let i = 0; i < 64; i++) {
            if (fc[i].enabled === 0 && i !== 40) fc[i] = { ...TRUE_LC };
        }
        const p = planTriggerWrites(fc, ROLES, read(fc), { camber: { channel: 10, thermal: 1333, speed: 1666 }, butterfly: { channel: 9, low: 1300, high: 1700 } });
        assert.deepEqual(p.writes, []);
        assert.deepEqual(p.problems, [{ code: 'NO_FREE_SLOTS', needed: 2, free: 1 }]);
    });
    test('helpers stay where they are when the middle range moves', () => {
        const fc = fcGated({ 7: ACT(AND(10, 11), 0), 10: GT(9, 1300), 11: LT(9, 1700) });
        const p = planTriggerWrites(fc, ROLES, read(fc), { ...unchanged, butterfly: { channel: 9, low: 1300, high: 1750 } });
        assert.deepEqual(p.writes, [{ index: 11, condition: LT(9, 1750) }]);
    });
    test('back to an end: role first, then the helpers are freed, the gate stays', () => {
        const fc = fcGated({ 7: ACT(AND(10, 11), 0), 10: GT(9, 1300), 11: LT(9, 1700) });
        const p = planTriggerWrites(fc, ROLES, read(fc), unchanged);
        assert.deepEqual(p.writes, [
            { index: 7, condition: ACT(GT(9, 1666), 0) },
            { index: 10, condition: EMPTY },
            { index: 11, condition: EMPTY },
        ]);
    });
    test('a helper something else refers to is kept', () => {
        const fc = fcGated({ 7: ACT(AND(10, 11), 0), 10: GT(9, 1300), 11: LT(9, 1700), 30: { ...TRUE_LC, activatorId: 10 } });
        const p = planTriggerWrites(fc, ROLES, read(fc), unchanged);
        assert.deepEqual(p.writes, [{ index: 7, condition: ACT(GT(9, 1666), 0) }, { index: 11, condition: EMPTY }]);
        assert.deepEqual(p.notes, [{ code: 'HELPER_KEPT', index: 10 }]);
    });
    test('whole scale: problem, nothing written', () => {
        const fc = fcGated();
        const p = planTriggerWrites(fc, ROLES, read(fc), { camber: { channel: 10, thermal: 1333, speed: 1666 }, butterfly: { channel: 9, low: 900, high: 2100 } });
        assert.deepEqual(p.writes, []);
        assert.deepEqual(p.problems, [{ code: 'BUTTERFLY_ALL' }]);
    });
    test('(a) a role that does not match is never written', () => {
        const fc = fcGated({ 5: { ...EMPTY } });
        const p = planTriggerWrites(fc, ROLES, read(fc), { ...unchanged, camber: { channel: 10, thermal: 1300, speed: 1700 } });
        assert.deepEqual(p.writes, []);
        // a butterfly role with a foreign activator is never written either (no gate added)
        const foreign = fcGated({ 7: ACT(GT(9, 1666), 20), 20: GT(10, 1500) });
        assert.deepEqual(planTriggerWrites(foreign, ROLES, read(foreign), unchanged).writes, []);
        // nor a camber role with a foreign activator; butterfly without gate gets a new one alone
        const foreignCamber = fcWithBuild({ 5: ACT(LT(8, 1333), 20), 20: GT(10, 1500) });
        assert.deepEqual(planTriggerWrites(foreignCamber, ROLES, read(foreignCamber), unchanged).writes,
            [{ index: 0, condition: GATE }, { index: 7, condition: ACT(GT(9, 1666), 0) }]);
    });

    // FC as the Servo Wizard built it, without gate: Save adds one gate, then gates both camber
    // comparisons (unchanged thresholds) and the butterfly role
    const CAMBER_ON_GATE_0 = [{ index: 5, condition: ACT(LT(8, 1333), 0) }, { index: 4, condition: ACT(GT(8, 1666), 0) }];
    test('without gate and unchanged: one gate in the lowest free slot, then all three roles on it', () => {
        const fc = fcWithBuild();
        const p = planTriggerWrites(fc, ROLES, read(fc), unchanged);
        assert.deepEqual(p.writes, [
            { index: 0, condition: GATE },
            ...CAMBER_ON_GATE_0,
            { index: 7, condition: ACT(GT(9, 1666), 0) },
        ]);
    });
    test('without gate, range from 900: gate, camber, then LOWER_THAN gated', () => {
        const fc = fcWithBuild();
        const p = planTriggerWrites(fc, ROLES, read(fc), { ...unchanged, butterfly: { channel: 9, low: 900, high: 1333 } });
        assert.deepEqual(p.writes, [{ index: 0, condition: GATE }, ...CAMBER_ON_GATE_0, { index: 7, condition: ACT(LT(9, 1333), 0) }]);
    });
    test('without gate, into the middle: three slots (gate, helpers), then the gated AND', () => {
        const fc = fcWithBuild();
        const p = planTriggerWrites(fc, ROLES, read(fc), { ...unchanged, butterfly: { channel: 9, low: 1300, high: 1700 } });
        assert.deepEqual(p.writes, [
            { index: 0, condition: GATE },
            ...CAMBER_ON_GATE_0,
            { index: 1, condition: GT(9, 1300) },
            { index: 2, condition: LT(9, 1700) },
            { index: 7, condition: ACT(AND(1, 2), 0) },
        ]);
    });
    test('without gate, middle range already there: gate, helpers untouched, AND keeps its operand order', () => {
        const fc = fcWithBuild({ 7: AND(11, 10), 10: GT(9, 1300), 11: LT(9, 1700) });
        const p = planTriggerWrites(fc, ROLES, read(fc), { ...unchanged, butterfly: { channel: 9, low: 1300, high: 1700 } });
        assert.deepEqual(p.writes, [{ index: 0, condition: GATE }, ...CAMBER_ON_GATE_0, { index: 7, condition: ACT(AND(11, 10), 0) }]);
    });
    test('without gate, back to an end: gate, roles, helpers freed', () => {
        const fc = fcWithBuild({ 7: AND(10, 11), 10: GT(9, 1300), 11: LT(9, 1700) });
        const p = planTriggerWrites(fc, ROLES, read(fc), unchanged);
        assert.deepEqual(p.writes, [
            { index: 0, condition: GATE },
            ...CAMBER_ON_GATE_0,
            { index: 7, condition: ACT(GT(9, 1666), 0) },
            { index: 10, condition: EMPTY },
            { index: 11, condition: EMPTY },
        ]);
    });
    test('(b) no free slot for the gate: problem, nothing written (camber neither)', () => {
        const fc = fcWithBuild();
        for (let i = 0; i < 64; i++) {
            if (fc[i].enabled === 0) fc[i] = { ...TRUE_LC };
        }
        const p = planTriggerWrites(fc, ROLES, read(fc), { ...unchanged, camber: { channel: 10, thermal: 1333, speed: 1666 } });
        assert.deepEqual(p.writes, []);
        assert.deepEqual(p.problems, [{ code: 'NO_FREE_SLOTS', needed: 1, free: 0 }]);
    });
    test('(b) gate and middle range need three, two free: problem, nothing written', () => {
        const fc = fcWithBuild();
        for (let i = 0; i < 64; i++) {
            if (fc[i].enabled === 0 && i !== 40 && i !== 41) fc[i] = { ...TRUE_LC };
        }
        const p = planTriggerWrites(fc, ROLES, read(fc), { ...unchanged, butterfly: { channel: 9, low: 1300, high: 1700 } });
        assert.deepEqual(p.writes, []);
        assert.deepEqual(p.problems, [{ code: 'NO_FREE_SLOTS', needed: 3, free: 2 }]);
    });
    test('camber alone (no butterfly role): the gate is laid out for camber', () => {
        const fc = fcWithBuild({ 7: { ...EMPTY } });
        const roles = { camberSpeed: 4, camberThermal: 5, camberMid: 6 };
        assert.deepEqual(planTriggerWrites(fc, roles, read(fc, roles), { camber: unchanged.camber, butterfly: null }).writes, [
            { index: 0, condition: GATE },
            { index: 5, condition: ACT(LT(8, 1333), 0) },
            { index: 4, condition: ACT(GT(8, 1666), 0) },
        ]);
    });
    test('gate only on butterfly: reused for camber', () => {
        const fc = fcWithBuild({ 3: GATE, 7: ACT(GT(9, 1666), 3) });
        assert.deepEqual(planTriggerWrites(fc, ROLES, read(fc), unchanged).writes, [
            { index: 5, condition: ACT(LT(8, 1333), 3) },
            { index: 4, condition: ACT(GT(8, 1666), 3) },
        ]);
    });
    test('gate only on camber: reused for butterfly', () => {
        const fc = fcWithBuild({ 3: GATE, 4: ACT(GT(8, 1666), 3), 5: ACT(LT(8, 1333), 3) });
        assert.deepEqual(planTriggerWrites(fc, ROLES, read(fc), unchanged).writes, [{ index: 7, condition: ACT(GT(9, 1666), 3) }]);
    });
    test('camber half gated: the missing activator is completed', () => {
        const fc = fcGated({ 5: LT(8, 1333) });
        assert.deepEqual(planTriggerWrites(fc, ROLES, read(fc), unchanged).writes, [{ index: 5, condition: ACT(LT(8, 1333), 0) }]);
    });
    test('read-back comparison and reading comparison', () => {
        const writes = [{ index: 5, condition: LT(8, 1300) }, { index: 4, condition: GT(8, 1700) }];
        assert.deepEqual(verifyWrites(writes, fcWithBuild({ 5: LT(8, 1300), 4: GT(8, 1700) })), []);
        assert.deepEqual(verifyWrites(writes, fcWithBuild({ 5: LT(8, 1300) })), [4]);
        assert.deepEqual(verifyWrites(writes, null), [5, 4]);
        assert.equal(sameReading(read(fcWithBuild()), read(fcWithBuild())), true);
        assert.equal(sameReading(read(fcWithBuild()), read(fcWithBuild({ 7: GT(9, 1700) }))), false);
    });
});

describe('save sequence', () => {
    const WRITES = [{ index: 5, condition: LT(8, 1300) }, { index: 4, condition: GT(8, 1700) }];

    // Fake FC: records every step; over() changes one dependency per test
    function deps(over = {}) {
        const calls = [];
        const after = fcWithBuild({ 5: LT(8, 1300), 4: GT(8, 1700) });
        let reads = 0;
        const d = {
            blocker: () => { calls.push('blocker'); return null; },
            readConditions: async () => { calls.push('read'); reads++; return reads === 1 ? fcWithBuild() : after; },
            replan: () => { calls.push('replan'); return { writes: WRITES }; },
            writeCondition: async (w) => { calls.push(`write${w.index}`); return true; },
            sendModeRanges: async () => { calls.push('modes'); return true; },
            saveToEeprom: async () => { calls.push('eeprom'); return true; },
            ...over(calls),
        };
        return { d, calls };
    }
    const none = () => ({});

    test('read, write, read back, modes, EEPROM once', async () => {
        const { d, calls } = deps(none);
        const r = await runTriggerSave(d);
        assert.equal(r.status, 'saved');
        assert.equal(r.written, 2);
        assert.deepEqual(calls, ['blocker', 'read', 'replan', 'blocker', 'write5', 'write4', 'read', 'modes', 'eeprom']);
    });
    test('nothing to write after the fresh read: modes and EEPROM only', async () => {
        const { d, calls } = deps(() => ({ replan: () => ({ writes: [] }) }));
        const r = await runTriggerSave(d);
        assert.equal(r.status, 'saved');
        assert.deepEqual(calls, ['blocker', 'read', 'blocker', 'modes', 'eeprom']);
    });
    // Fault case (d)
    test('(d) armed: nothing read, written or stored', async () => {
        const { d, calls } = deps((c) => ({ blocker: () => { c.push('blocker'); return 'armed'; } }));
        const r = await runTriggerSave(d);
        assert.deepEqual([r.status, r.reason], ['blocked', 'armed']);
        assert.deepEqual(calls, ['blocker']);
    });
    test('(d) armed during the fresh read: nothing written', async () => {
        let n = 0;
        const { d, calls } = deps((c) => ({ blocker: () => { c.push('blocker'); n++; return n === 2 ? 'armed' : null; } }));
        const r = await runTriggerSave(d);
        assert.equal(r.status, 'blocked');
        assert.equal(calls.some((s) => s.startsWith('write') || s === 'modes' || s === 'eeprom'), false);
    });
    // Fault case (c)
    test('(c) a write is lost: no mode ranges, no EEPROM', async () => {
        const { d, calls } = deps((c) => ({ writeCondition: async (w) => { c.push(`write${w.index}`); return w.index !== 4; } }));
        const r = await runTriggerSave(d);
        assert.deepEqual([r.status, r.step, r.written, r.index], ['failed', 'write', 1, 4]);
        assert.deepEqual(calls, ['blocker', 'read', 'replan', 'blocker', 'write5', 'write4']);
    });
    test('(c) connection gone at the read-back: no EEPROM', async () => {
        let reads = 0;
        const { d, calls } = deps((c) => ({ readConditions: async () => { c.push('read'); reads++; return reads === 1 ? fcWithBuild() : null; } }));
        const r = await runTriggerSave(d);
        assert.deepEqual([r.status, r.step], ['failed', 'readback']);
        assert.equal(calls.includes('eeprom'), false);
        assert.equal(calls.includes('modes'), false);
    });
    test('(c) read-back differs: no EEPROM', async () => {
        let reads = 0;
        const { d, calls } = deps((c) => ({ readConditions: async () => { c.push('read'); reads++; return reads === 1 ? fcWithBuild() : fcWithBuild({ 5: LT(8, 1300) }); } }));
        const r = await runTriggerSave(d);
        assert.deepEqual([r.status, r.step, r.indexes], ['failed', 'verify', [4]]);
        assert.equal(calls.includes('eeprom'), false);
    });
    test('(c) fresh read fails: nothing written', async () => {
        const { d, calls } = deps((c) => ({ readConditions: async () => { c.push('read'); return null; } }));
        const r = await runTriggerSave(d);
        assert.deepEqual([r.status, r.step], ['failed', 'read']);
        assert.deepEqual(calls, ['blocker', 'read']);
    });
    test('(c) mode ranges not sent: no EEPROM', async () => {
        const { d, calls } = deps((c) => ({ sendModeRanges: async () => { c.push('modes'); return false; } }));
        const r = await runTriggerSave(d);
        assert.deepEqual([r.status, r.step], ['failed', 'modes']);
        assert.equal(calls.includes('eeprom'), false);
    });
    test('(c) EEPROM not confirmed', async () => {
        const { d } = deps((c) => ({ saveToEeprom: async () => { c.push('eeprom'); return false; } }));
        assert.deepEqual((await runTriggerSave(d)).step, 'eeprom');
    });
    test('(c) an exception stops the run before EEPROM', async () => {
        const { d, calls } = deps(() => ({ writeCondition: async () => { throw new Error('port closed'); } }));
        const r = await runTriggerSave(d);
        assert.deepEqual([r.status, r.step, r.error], ['failed', 'error', 'port closed']);
        assert.equal(calls.includes('eeprom'), false);
    });
    test('(a) FC changed since the rows were drawn: nothing written', async () => {
        const { d, calls } = deps((c) => ({ replan: () => { c.push('replan'); return { changed: true }; } }));
        const r = await runTriggerSave(d);
        assert.equal(r.status, 'changed');
        assert.deepEqual(calls, ['blocker', 'read', 'replan']);
    });
    test('a request that never answers ends in the fallback', async () => {
        assert.equal(await withTimeout(new Promise(() => {}), 10, false), false);
        assert.equal(await withTimeout(Promise.resolve(7), 1000, false), 7);
        assert.equal(await withTimeout(Promise.reject(new Error('x')), 1000, null), null);
    });
});

// Flaps without the Servo Wizard's roles: a hint in the Camber category instead of nothing
describe('the flaps hint', () => {
    // INPUT_FEATURE_FLAPS = 14, inav maintenance-10.x src/main/flight/servos.h:41 (fed while FLAPERON is on, servos.c:692)
    const FLAPS = 14;
    const ROLES = { camberSpeed: 1, camberThermal: 2, camberMid: 3 };

    test('flaps: a used servo rule of either mixer profile reads the flap input', () => {
        assert.equal(SERVO_INPUT_FLAPS, FLAPS);
        assert.equal(hasFlapRules([{ used: true, input: 0 }, { used: true, input: FLAPS }]), true);
        assert.equal(hasFlapRules([{ used: true, input: '14' }]), true);           // as the MSP layer may hand it over
        assert.equal(hasFlapRules([{ used: false, input: FLAPS }]), false);        // an empty slot
        assert.equal(hasFlapRules([{ used: true, input: 8 }, { used: true, input: 15 }]), false);   // RC CH5, RC CH9
        assert.equal(hasFlapRules([]), false);
        assert.equal(hasFlapRules(null), false);                                    // not read
        assert.equal(hasFlapRules([null, undefined]), false);
    });

    test('what the Modes tab shows: the boxes with roles, the hint with flaps only, else nothing', () => {
        const flaps = [{ used: true, input: FLAPS }];
        assert.equal(camberDisplay(ROLES, flaps), 'boxes');
        assert.equal(camberDisplay(ROLES, []), 'boxes');
        assert.equal(camberDisplay(ROLES, null), 'boxes');
        assert.equal(camberDisplay(null, flaps), 'hint');
        assert.equal(camberDisplay(null, [{ used: true, input: 1 }]), 'none');
        assert.equal(camberDisplay(null, null), 'none');
    });

    test('the tab: the hint only where there are no boxes, in the tab\'s note look, with its text', () => {
        const tab = readFileSync(new URL('../tabs/auxiliary.js', import.meta.url), 'utf8');
        const html = readFileSync(new URL('../tabs/auxiliary.html', import.meta.url), 'utf8');
        const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
        const fn = (name) => /^function NAME\([\s\S]*?^}/m.source.replace('NAME', name);
        const render = new RegExp(fn('renderGliderTriggers'), 'm').exec(tab)[0];
        // only in the branch without a model (no roles, or not read): with roles everything stays as it was
        assert.match(render, /if \(!glider\.model\) \{\n\s+interval\.remove\('glider_lc_status'\);\n\s+renderGliderFlapsHint\(\$body\);\n\s+return;/);
        assert.equal(render.split('renderGliderFlapsHint').length - 1, 1);
        const hint = new RegExp(fn('renderGliderFlapsHint'), 'm').exec(tab)[0];
        assert.match(hint, /camberDisplay\(glider\.roles, glider\.rules\) !== 'hint'/);
        // the classes of the tab's own notes (tabs/auxiliary.html), the Camber category of the boxes, removed with them
        assert.match(html, /<div class="note[^"]*">\s*<div class="note_spacer">/);
        const row = new RegExp(fn('gliderNoteRow'), 'm').exec(tab)[0];
        assert.match(row, /'<div class="note">'/);
        assert.match(row, /'<div class="note_spacer">'/);
        assert.match(row, /class="glider-row"/);
        assert.match(hint, /gliderSection\('camber'\)/);
        assert.match(hint, /gliderNoteRow\('auxiliaryGliderFlapsHint'\)/);
        assert.match(messages.auxiliaryGliderFlapsHint.message, /Servo Wizard/);
        // the servo rules are only read, and dropped when overtaken or when roles came meanwhile
        const load = new RegExp(fn('loadGliderFlaps'), 'm').exec(tab)[0];
        assert.match(load, /readServoMixRules\(/);
        assert.doesNotMatch(load, /send|save|write/i);
        const read = new RegExp(fn('readServoMixRules'), 'm').exec(tab)[0];
        assert.match(read, /mspHelper\.loadServoMixRules\(/);
        assert.doesNotMatch(read, /send|save|write/i);
        assert.match(load, /if \(!glider\.shown \|\| seq !== glider\.flapsSeq \|\| glider\.roles\) \{/);
    });
});
