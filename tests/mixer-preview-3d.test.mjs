#!/usr/bin/env node
/**
 * Mixer tab 3D preview: which rules the model and its numbers come from
 * (js/mixerPreviewModel.js), the labels that result (describePreset), and when the
 * servo wizard build is still what the FC has (js/servoWizardUi.js wizardPreview).
 * Presets are written by hand in the js/model.js shape; numbers by hand from the
 * INAV conventions: motor n = n-th motor rule, servo label S<target>;
 * motor position from the weights: roll -1 = right (+X), pitch +1 = rear (+Z).
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { previewSource, usedServoRules, usedMotorRules } from '../js/mixerPreviewModel.js';
import { describePreset } from '../js/vehicle3dModel.js';
import { wizardPreview } from '../js/servoWizardUi.js';
import { buildSurfaces, SW_INPUT } from '../js/servoWizardGenerator.js';

const m = (throttle, roll, pitch, yaw) => ({ getThrottle: () => throttle, getRoll: () => roll, getPitch: () => pitch, getYaw: () => yaw });
const s = (target, input, rate) => ({ getTarget: () => target, getInput: () => input, getRate: () => rate });

// Quad X as in js/model.js: 1 rear right, 2 front right, 3 rear left, 4 front left
const QUAD_X = { id: 3, platform: 0, name: 'Quad X',
    motorMixer: [m(1, -1, 1, -1), m(1, -1, -1, 1), m(1, 1, 1, 1), m(1, 1, -1, -1)], servoMixer: [] };
// Airplane: ailerons on servo 1 and 2 (roll), elevator 3 (pitch), rudder 4 (yaw), one motor
const PLANE = { id: 14, platform: 1, name: 'Airplane', motorMixer: [m(1, 0, 0, 0)],
    servoMixer: [s(1, 0, 100), s(2, 0, 100), s(3, 1, 100), s(4, 2, 100)] };

describe('rules the preview uses', () => {
    test('preset loaded on the FC: the FC rules, also in another order', () => {
        const fc = [m(1, 1, -1, -1), m(1, -1, 1, -1), m(1, -1, -1, 1), m(1, 1, 1, 1)];
        const src = previewSource({ preset: QUAD_X, loadedPresetId: 3, servoRules: [], motorRules: fc });
        assert.equal(src.kind, 'preset');
        assert.deepEqual(src.servoMixer, []);
        assert.deepEqual(src.motorMixer[0], { throttle: 1, roll: 1, pitch: -1, yaw: -1 });
    });

    test('another preset in the dropdown: that preset with its own rules', () => {
        const fc = [m(1, 1, -1, -1)];
        const src = previewSource({ preset: QUAD_X, loadedPresetId: 14, servoRules: [], motorRules: fc });
        assert.deepEqual(src.servoMixer, []);
        assert.equal(src.motorMixer.length, 4);
    });

    test('loaded but the FC has no motor rules: the preset motors', () => {
        const src = previewSource({ preset: PLANE, loadedPresetId: '14', servoRules: [s(5, 0, 100)], motorRules: [] });
        assert.deepEqual(src.motorMixer, [{ throttle: 1, roll: 0, pitch: 0, yaw: 0 }]);
        assert.deepEqual(src.servoMixer, [{ target: 5, input: 0, rate: 100 }]);
    });

    test('as the firmware counts: servo list ends at rate 0, motors at throttle 0', () => {
        assert.deepEqual(usedServoRules([s(1, 0, 50), s(2, 0, 0), s(3, 0, 50)]), [{ target: 1, input: 0, rate: 50 }]);
        assert.equal(usedMotorRules([m(1, 0, 0, 0), m(0, 0, 0, 0), m(1, 1, 1, 1)]).length, 1);
    });

    test('the key follows every rule change (the model is rebuilt without reloading)', () => {
        const a = previewSource({ preset: PLANE, loadedPresetId: 14, servoRules: [s(1, 0, 100)], motorRules: [] });
        const b = previewSource({ preset: PLANE, loadedPresetId: 14, servoRules: [s(1, 0, 100), s(2, 1, 100)], motorRules: [] });
        const c = previewSource({ preset: PLANE, loadedPresetId: 14, servoRules: [s(1, 0, -100)], motorRules: [] });
        assert.notEqual(a.key, b.key);
        assert.notEqual(a.key, c.key);
        assert.equal(a.key, previewSource({ preset: PLANE, loadedPresetId: 14, servoRules: [s(1, 0, 100)], motorRules: [] }).key);
    });

    test('a valid wizard build wins; no preset: nothing', () => {
        const build = { ailerons: 1 };
        const src = previewSource({ preset: PLANE, loadedPresetId: 14, wizard: { build, labels: {} } });
        assert.equal(src.kind, 'build');
        assert.equal(previewSource({ preset: null }), null);
    });
});

describe('numbers on the model come from the FC rules', () => {
    const labelsOf = (d, key) => d.parts.filter((p) => p[key] !== null && p[key] !== undefined).map((p) => [p[key], p.label]);

    test('airplane: servos moved to 5..8 on the FC carry S5..S8', () => {
        const fc = [s(5, 0, 100), s(6, 0, 100), s(7, 1, 100), s(8, 2, 100)];
        const src = previewSource({ preset: PLANE, loadedPresetId: 14, servoRules: fc, motorRules: [m(1, 0, 0, 0)] });
        const d = describePreset(src.preset, { servoMixer: src.servoMixer, motorMixer: src.motorMixer });
        const labels = labelsOf(d, 'servo').map(([, l]) => l).sort();
        assert.deepEqual(labels, ['S5', 'S6', 'S7', 'S8']);
    });

    test('quad: motor 1 sits where the FC rule 1 puts it (front left here)', () => {
        const fc = [m(1, 1, -1, -1), m(1, -1, 1, -1), m(1, -1, -1, 1), m(1, 1, 1, 1)];
        const src = previewSource({ preset: QUAD_X, loadedPresetId: 3, servoRules: [], motorRules: fc });
        const d = describePreset(src.preset, { servoMixer: src.servoMixer, motorMixer: src.motorMixer });
        const m1 = d.parts.find((p) => p.motor === 1);
        assert.equal(m1.label, 'M1');
        assert.ok(m1.rotor.origin[0] < 0 && m1.rotor.origin[2] < 0, `origin ${m1.rotor.origin}`);
        const m2 = d.parts.find((p) => p.motor === 2);
        assert.ok(m2.rotor.origin[0] > 0 && m2.rotor.origin[2] > 0, 'motor 2 rear right');
    });
});

describe('wizard build still valid', () => {
    const build = { ailerons: 1, flaps: 0, tail: 'conventional', drive: 'none' };
    const surfaces = buildSurfaces(build).surfaces.map((x) => x.id);
    const rules = [[1, 0, 100], [2, 0, 100], [3, 1, 100], [4, 2, 100]];
    const servos = Object.fromEntries(surfaces.map((id, i) => [id, i + 1]));
    const entry = { build, result: { rules, servos, labels: Object.fromEntries(surfaces.map((id, i) => [id, `S${i + 2}`])) } };
    const presetFor = () => 14;
    const fcRules = rules.map(([t, i, r]) => s(t, i, r)).concat([s(0, 0, 0), s(9, 9, 9)]);

    test('same preset and exactly the wizard rules: the build with S<servo> on every surface', () => {
        const p = wizardPreview({ entry, appliedPreset: 14, rules: fcRules, presetFor });
        assert.ok(p);
        assert.deepEqual(Object.keys(p.labels).sort(), [...surfaces].sort());
        surfaces.forEach((id, i) => assert.equal(p.labels[id], `S${i + 1}`));
    });

    test('a switched compensation the pilot added to the elevator (MAX rule) keeps it valid; on another servo it does not', () => {
        const withRule = (target) => [...rules.map(([t, i, r]) => s(t, i, r)), s(target, SW_INPUT.MAX, -6)];
        assert.deepEqual(wizardPreview({ entry, appliedPreset: 14, rules: withRule(servos.elevator), presetFor }),
            wizardPreview({ entry, appliedPreset: 14, rules: fcRules, presetFor }));
        assert.equal(wizardPreview({ entry, appliedPreset: 14, rules: withRule(servos.aileron1L), presetFor }), null);
    });

    test('other preset chosen in the dropdown: not valid', () => {
        assert.equal(wizardPreview({ entry, appliedPreset: 28, rules: fcRules, presetFor }), null);
    });

    test('a run for another build was aborted: the build that was written counts, not the one started last', () => {
        const aborted = { build: { ...build, flaps: 1, drive: 'twin' }, result: { ...entry.result, build } };
        const byBuild = (b) => (b.drive === 'twin' ? 26 : 14);
        assert.deepEqual(wizardPreview({ entry: aborted, appliedPreset: 14, rules: fcRules, presetFor: byBuild }),
            wizardPreview({ entry, appliedPreset: 14, rules: fcRules, presetFor }));
        assert.equal(wizardPreview({ entry: aborted, appliedPreset: 26, rules: fcRules, presetFor: byBuild }), null);
    });

    test('weights changed on the Mixer tab: still valid, the rules are the same by servo and input', () => {
        const changed = rules.map(([t, i, r], k) => s(t, i, k === 2 ? -r : 60));
        const p = wizardPreview({ entry, appliedPreset: 14, rules: changed, presetFor });
        assert.ok(p);
        surfaces.forEach((id, i) => assert.equal(p.labels[id], `S${i + 1}`));
    });

    test('one rule on another servo or input, added or removed: not valid', () => {
        // third rule: elevator on servo 3 from pitch (1)
        const otherInput = rules.map(([t, i, r], k) => s(t, k === 2 ? 2 : i, r));
        assert.equal(wizardPreview({ entry, appliedPreset: 14, rules: otherInput, presetFor }), null);
        const otherServo = rules.map(([t, i, r], k) => s(k === 2 ? 5 : t, i, r));
        assert.equal(wizardPreview({ entry, appliedPreset: 14, rules: otherServo, presetFor }), null);
        assert.equal(wizardPreview({ entry, appliedPreset: 14, rules: fcRules.slice(0, 3), presetFor }), null);
        assert.equal(wizardPreview({ entry, appliedPreset: 14, rules: [...rules.map(([t, i, r]) => s(t, i, r)), s(5, 0, 100)], presetFor }), null);
    });

    test('no result, or a result saved before the servo numbers: none / the pad labels', () => {
        assert.equal(wizardPreview({ entry: { build }, appliedPreset: 14, rules: fcRules, presetFor }), null);
        assert.equal(wizardPreview({ entry: { build, result: { servos } }, appliedPreset: 14, rules: fcRules, presetFor }), null);
        const old = { build, result: { rules, labels: entry.result.labels } };
        const p = wizardPreview({ entry: old, appliedPreset: 14, rules: fcRules, presetFor });
        surfaces.forEach((id, i) => assert.equal(p.labels[id], `S${i + 2}`));
    });
});
