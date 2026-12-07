#!/usr/bin/env node
/**
 * One "Fixed Wing Aircraft" entry in the first-start dialog; the flight
 * values of a tail or a flying wing come with the mixer preset (js/fixedWingTuning.js).
 * Expected values by hand from the two former dialog entries "Airplane with a Tail" and
 * "Airplane without a Tail (Wing, Delta, etc)".
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FIXED_WING_TUNING, PROFILE_SETTINGS, fixedWingKind, tuningChanges, applyFixedWingTuning, formatTuningChanges, tuningLog } from '../js/fixedWingTuning.js';
import entries from '../js/defaults_dialog_entries.js';

test('one fixed wing entry, with the tail mixer and the tail values', () => {
    assert.deepEqual(entries.map((e) => e.title), ['Mini Quad with 3" propellers', 'Mini Quad with 5" propellers',
        'Mini Quad with 7" propellers', 'Fixed Wing Aircraft', 'Rovers & Boats', 'Keep current settings (Not recommended)']);
    const e = entries.find((x) => x.title === 'Fixed Wing Aircraft');
    assert.deepEqual([e.id, e.mixerToApply], [3, 14]);
    const v = Object.fromEntries(e.settings.map((s) => [s.key, s.value]));
    assert.equal(e.settings.length, 52, 'as many settings as the former airplane entry');
    assert.deepEqual([v.fw_p_yaw, v.fw_d_yaw, v.fw_ff_yaw, v.nav_fw_launch_max_angle, v.platform_type], [50, 20, 255, 45, 'AIRPLANE']);
});

test('the twelve values per kind', () => {
    assert.deepEqual(Object.keys(FIXED_WING_TUNING.tail), Object.keys(FIXED_WING_TUNING.wing));
    assert.equal(Object.keys(FIXED_WING_TUNING.tail).length, 12);
    assert.deepEqual([FIXED_WING_TUNING.wing.fw_p_yaw, FIXED_WING_TUNING.wing.nav_fw_bank_angle, FIXED_WING_TUNING.wing.fw_turn_assist_pitch_gain], [20, 45, 0.3]);
});

test('kind from the airframe tail: flying wing with or without rudder = wing', () => {
    assert.equal(fixedWingKind('none'), 'wing');
    assert.equal(fixedWingKind('wingRudder'), 'wing');
    assert.equal(fixedWingKind('conventional'), 'tail');
    assert.equal(fixedWingKind('vtail'), 'tail');
    assert.equal(fixedWingKind(undefined), null);
});

test('only values still at the other kind\'s default change; tuned values stay', () => {
    const current = { ...FIXED_WING_TUNING.tail, fw_p_yaw: 38, nav_wp_radius: 1000 };
    const c = tuningChanges('wing', current);
    assert.equal(c.some((x) => x.key === 'fw_p_yaw'), false, 'tuned by the user');
    assert.equal(c.some((x) => x.key === 'nav_wp_radius'), false, 'already the wing value');
    assert.deepEqual(c.find((x) => x.key === 'fw_turn_assist_pitch_gain'), { key: 'fw_turn_assist_pitch_gain', from: 0.4, to: 0.3 });
    assert.equal(c.length, 10);
    assert.deepEqual(tuningChanges('tail', FIXED_WING_TUNING.tail), []);
    assert.deepEqual(tuningChanges(null, FIXED_WING_TUNING.tail), []);
});

test('apply without selectProfile: reads the twelve, writes the changes only, active profile', async () => {
    const fc = { ...FIXED_WING_TUNING.tail, fw_p_yaw: 38 };
    const writes = [];
    const helper = { getSetting: async (k) => ({ value: fc[k] }), setSetting: async (k, v) => { writes.push([k, v]); fc[k] = v; return true; } };
    const changes = await applyFixedWingTuning(helper, 'wing');
    assert.equal(writes.length, 11);
    assert.equal(fc.fw_p_yaw, 38);
    assert.equal(fc.nav_fw_launch_max_angle, 75);
    assert.deepEqual(changes.map((c) => c.key).sort(), writes.map((w) => w[0]).sort());
    assert.equal(changes.some((c) => 'profile' in c), false, 'no profile tag for the active profile only');
    assert.deepEqual(changes.rejected, []);
    assert.deepEqual(await applyFixedWingTuning(helper, 'wing'), [], 'second time nothing');
});

test('the nine control profile settings: as in js/fc.js getControlProfileParameters', () => {
    const src = readFileSync(new URL('../js/fc.js', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('getControlProfileParameters'), src.indexOf(']', src.indexOf('getControlProfileParameters')));
    const inFc = Object.keys(FIXED_WING_TUNING.tail).filter((k) => body.includes(`'${k}'`));
    assert.deepEqual([...inFc].sort(), [...PROFILE_SETTINGS].sort());
    // by hand from firmware settings.yaml: PG_PID_PROFILE (PROFILE_VALUE) vs PG_NAV_CONFIG
    assert.deepEqual([...PROFILE_SETTINGS].sort(), ['fw_d_yaw', 'fw_ff_pitch', 'fw_ff_yaw', 'fw_p_yaw',
        'fw_turn_assist_pitch_gain', 'max_angle_inclination_rll', 'nav_fw_pos_xy_p', 'nav_fw_pos_z_d', 'nav_fw_pos_z_p']);
});

// FC with three control profiles: profile settings read and write the active profile
function mockFc({ profiles, global, active, refuse = () => false, refuseSelect = () => false }) {
    const fc = { profiles, global, active, selects: [], writes: [] };
    fc.helper = {
        currentProfile: active,
        getSetting: async (k) => ({ value: PROFILE_SETTINGS.includes(k) ? fc.profiles[fc.active][k] : fc.global[k] }),
        setSetting: async (k, v) => {
            if (refuse(k, fc.active)) return false;
            fc.writes.push([k, v, PROFILE_SETTINGS.includes(k) ? fc.active : 'global']);
            if (PROFILE_SETTINGS.includes(k)) fc.profiles[fc.active][k] = v; else fc.global[k] = v;
            return true;
        },
        selectProfile: async (i) => {
            fc.selects.push(i);
            if (refuseSelect(i)) throw new Error('refused');
            fc.active = i;
        },
    };
    return fc;
}
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
const GLOBAL = ['nav_fw_bank_angle', 'nav_wp_radius', 'nav_fw_launch_max_angle'];

test('apply with selectProfile: each control profile on its own, globals once, active profile again', async () => {
    const tail = pick(FIXED_WING_TUNING.tail, PROFILE_SETTINGS);
    const wing = pick(FIXED_WING_TUNING.wing, PROFILE_SETTINGS);
    const fc = mockFc({
        active: 1,
        global: { nav_fw_bank_angle: 35, nav_wp_radius: 900, nav_fw_launch_max_angle: 45 },
        profiles: [
            { ...tail },                                                              // all at tail defaults
            { ...tail, fw_p_yaw: 38, fw_turn_assist_pitch_gain: 0.4000000059604645 }, // tuned yaw P, float32 read
            { ...wing },                                                              // already wing
        ],
    });
    const changes = await applyFixedWingTuning(fc.helper, 'wing');

    assert.deepEqual(fc.selects, [0, 2, 1], 'active profile first without a switch, back to 1 at the end');
    assert.equal(fc.active, 1);
    assert.deepEqual(fc.global, { nav_fw_bank_angle: 45, nav_wp_radius: 900, nav_fw_launch_max_angle: 75 });
    assert.deepEqual(fc.profiles[0], wing);
    assert.deepEqual(fc.profiles[1], { ...wing, fw_p_yaw: 38 });
    assert.deepEqual(fc.profiles[2], wing);

    assert.equal(changes.length, 2 + 8 + 9);
    assert.deepEqual(changes.filter((c) => !('profile' in c)), [
        { key: 'nav_fw_bank_angle', from: 35, to: 45 },
        { key: 'nav_fw_launch_max_angle', from: 45, to: 75 },
    ]);
    assert.equal(changes.filter((c) => c.profile === 1).length, 8);
    assert.equal(changes.filter((c) => c.profile === 0).length, 9);
    assert.equal(changes.filter((c) => c.profile === 2).length, 0);
    assert.deepEqual(changes.find((c) => c.key === 'fw_turn_assist_pitch_gain' && c.profile === 1),
        { key: 'fw_turn_assist_pitch_gain', from: 0.4, to: 0.3, profile: 1 }, 'float32 noise rounded away');
    assert.deepEqual(changes.find((c) => c.key === 'fw_p_yaw' && c.profile === 0), { key: 'fw_p_yaw', from: 50, to: 20, profile: 0 });
    assert.equal(fc.writes.every(([k, , where]) => changes.some((c) => c.key === k && (c.profile ?? 'global') === where)), true);
    assert.deepEqual(changes.rejected, []);
});

test('apply with selectProfile but no valid currentProfile: active profile only, no switch', async () => {
    const fc = mockFc({ active: 0, global: pick(FIXED_WING_TUNING.tail, GLOBAL),
        profiles: [pick(FIXED_WING_TUNING.tail, PROFILE_SETTINGS), pick(FIXED_WING_TUNING.tail, PROFILE_SETTINGS), pick(FIXED_WING_TUNING.tail, PROFILE_SETTINGS)] });
    fc.helper.currentProfile = -1;   // FC.CONFIG.profile before the first status
    const changes = await applyFixedWingTuning(fc.helper, 'wing');
    assert.deepEqual(fc.selects, []);
    assert.equal(changes.length, 12);
    assert.deepEqual(fc.profiles[1], pick(FIXED_WING_TUNING.tail, PROFILE_SETTINGS));
});

test('refused writes and profile switches are not reported as set', async () => {
    const tail = pick(FIXED_WING_TUNING.tail, PROFILE_SETTINGS);
    const fc = mockFc({ active: 0, global: pick(FIXED_WING_TUNING.tail, GLOBAL), profiles: [{ ...tail }, { ...tail }, { ...tail }],
        refuse: (k, p) => (k === 'fw_d_yaw' && p === 0) || k === 'nav_wp_radius',
        refuseSelect: (i) => i === 2 });
    const changes = await applyFixedWingTuning(fc.helper, 'wing');
    assert.deepEqual(fc.selects, [1, 2, 0]);
    assert.equal(fc.active, 0);
    assert.equal(fc.profiles[0].fw_d_yaw, 20, 'refused write stays');
    assert.deepEqual(fc.profiles[2], tail, 'nothing written while the switch to profile 2 failed');
    assert.equal(changes.length, 2 + 8 + 9);
    assert.equal(changes.some((c) => c.key === 'fw_d_yaw' && c.profile === 0), false);
    assert.equal(changes.some((c) => c.key === 'nav_wp_radius'), false);
    assert.deepEqual(changes.rejected.slice(0, 2), [
        { key: 'nav_wp_radius', from: 800, to: 1000 },
        { key: 'fw_d_yaw', from: 20, to: 0, profile: 0 },
    ]);
    assert.equal(changes.rejected.length, 2 + 9);
    assert.deepEqual(changes.rejected[2], { key: 'fw_p_yaw', to: 20, profile: 2 });
    assert.equal(Object.keys(changes).includes('rejected'), false, 'not enumerable: deepEqual against plain arrays holds');
});

test('a failed switch back to the active profile is an error', async () => {
    const tail = pick(FIXED_WING_TUNING.tail, PROFILE_SETTINGS);
    const fc = mockFc({ active: 2, global: pick(FIXED_WING_TUNING.tail, GLOBAL), profiles: [{ ...tail }, { ...tail }, { ...tail }] });
    const select = fc.helper.selectProfile;
    fc.helper.selectProfile = async (i) => (fc.selects.length === 2 ? false : select(i));
    await assert.rejects(applyFixedWingTuning(fc.helper, 'wing'), (e) => /profile 3/.test(e.message) && e.changes.length === 3 + 9 + 9 + 9);
});

test('log text: rounded values, one entry per value pair with its profiles', () => {
    const name = (i) => `Control Profile ${i + 1}`;
    assert.equal(formatTuningChanges([
        { key: 'nav_wp_radius', from: 800, to: 1000 },
        { key: 'fw_p_yaw', from: 50, to: 20, profile: 0 },
        { key: 'fw_p_yaw', from: 50, to: 20, profile: 2 },
        { key: 'fw_p_yaw', from: 38, to: 20, profile: 1 },
        { key: 'fw_d_yaw', to: 0, profile: 1 },
    ], name), 'nav_wp_radius 800 → 1000, fw_p_yaw 50 → 20 (Control Profile 1, Control Profile 3), fw_p_yaw 38 → 20 (Control Profile 2), fw_d_yaw → 0 (Control Profile 2)');
    assert.equal(formatTuningChanges(tuningChanges('wing', { fw_turn_assist_pitch_gain: 0.4000000059604645 })), 'fw_turn_assist_pitch_gain 0.4 → 0.3');
});

test('log lines: the written changes with the kind, then the rejected ones; none without changes', () => {
    const translate = (key, params) => (params ? `${key}[${params.join('; ')}]` : key);
    const result = (written, rejected) => Object.defineProperty(written, 'rejected', { value: rejected });
    assert.deepEqual(tuningLog('wing', result([], []), translate), []);
    assert.deepEqual(tuningLog('wing', result([{ key: 'fw_p_yaw', from: 50, to: 20, profile: 1 }], []), translate),
        ['fixedWingTuningApplied[fixedWingKind_wing; fw_p_yaw 50 → 20 (sensorProfile2)]']);
    assert.deepEqual(tuningLog('tail', result([{ key: 'nav_wp_radius', from: 1000, to: 800 }], [{ key: 'fw_d_yaw', to: 20, profile: 2 }]), translate),
        ['fixedWingTuningApplied[fixedWingKind_tail; nav_wp_radius 1000 → 800]', 'fixedWingTuningRejected[fw_d_yaw → 20 (sensorProfile3)]']);
    assert.deepEqual(tuningLog('tail', result([], [{ key: 'fw_d_yaw', to: 20, profile: 0 }]), translate),
        ['fixedWingTuningRejected[fw_d_yaw → 20 (sensorProfile1)]']);
});
