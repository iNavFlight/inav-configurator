#!/usr/bin/env node
/**
 * Mixer presets 35 "Flying Wing with rudder", 36 "Flying Wing with differential thrust
 * and rudder", 37 "Airplane with differential thrust without rudder" (W6), the servo
 * wizard's tail option "flying wing with rudder" and its rudder in a fin on the rear
 * centre body (3D model and 2D avatar); the winglets stay static wing tips.
 *
 * Expected values are written by hand:
 *   - the presets' rules as specified (35: servos of preset 8 plus a rudder on servo 3,
 *     STABILIZED_YAW 100; 36: as 35 with the motors of preset 27; 37: servos of preset 30,
 *     motors of preset 26);
 *   - presetFor per build from the tail / drive / single aileron table below;
 *   - signs from the generator's convention (js/servoWizardGenerator.js header):
 *     YAW < 0 = yaw right, rudder +1 = trailing edge right;
 *   - rotations with three.js's own axis-angle code, not with the module's.
 * Model frame of the 3D model: +X right, +Y up, +Z aft.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import * as THREE from 'three';
import { makeHarness } from './helpers/harness.mjs';
import {
    normalizeBuild, generate, buildMixer, controlChecks, presetFor, motorRulesFor, isFlyingWing, TAIL, DIFFERENTIAL,
} from '../js/servoWizardGenerator.js';
import { describePreset, describeBuild, jointAngle } from '../js/vehicle3dModel.js';
import { createVehicleModel } from '../js/vehicle3dScene.js';
import { renderAvatar } from '../js/servoWizardAvatar.js';

// js/model.js uses Vite-style extensionless imports; load it through rewritten copies.
const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'servo-wizard-wing-rudder.test.mjs', 'wing-rudder-');
const fileUrl = (rel) => pathToFileURL(join(repoRoot, rel)).href;
const motorMixRuleUrl = rewriteAndWrite('js/motorMixRule.js', [
    [/from '\.\/helpers'/, `from '${fileUrl('js/helpers.js')}'`, 'helpers import'],
], 'motorMixRule');
const modelUrl = rewriteAndWrite('js/model.js', [
    [/from '\.\/motorMixRule'/, `from '${motorMixRuleUrl}'`, 'motorMixRule import'],
    [/from '\.\/servoMixRule'/, `from '${fileUrl('js/servoMixRule.js')}'`, 'servoMixRule import'],
], 'model');
const { mixer, PLATFORM } = await import(modelUrl);

const en = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url)));
const de = JSON.parse(readFileSync(new URL('../locale/de/messages.json', import.meta.url)));

const ROLL = 0, PITCH = 1, YAW = 2, THROTTLE = 3;
const preset = (id) => mixer.getById(id);
const motorRules = (p) => p.motorMixer.map((r) => [r.getThrottle(), r.getRoll(), r.getPitch(), r.getYaw()]);
const servoRules = (p) => p.servoMixer.map((r) => [r.getTarget(), r.getInput(), r.getRate()]);
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const turn = (point, joint, deg) => v3(point).sub(v3(joint.origin))
    .applyAxisAngle(v3(joint.axis).normalize(), THREE.MathUtils.degToRad(deg)).add(v3(joint.origin));
const stubTexture = () => new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
const movableIds = (d) => d.parts.filter((p) => p.movable).map((p) => p.id).sort();

describe('presets 35, 36, 37 in js/model.js', () => {
    const ELEVONS_AND_RUDDER = [[1, ROLL, 50], [1, PITCH, 50], [2, ROLL, -50], [2, PITCH, 50], [3, YAW, 100]];
    const EXPECTED = {
        35: { name: 'Flying Wing with rudder', model: 'flying_wing', image: 'flying_wing',
            motors: [[1, 0, 0, 0]], servos: ELEVONS_AND_RUDDER, hasFlaps: undefined },
        36: { name: 'Flying Wing with differential thrust and rudder', model: 'flying_wing', image: 'flying_wing',
            motors: [[1, 0, 0, 0.1], [1, 0, 0, -0.1]], servos: ELEVONS_AND_RUDDER, hasFlaps: undefined },
        37: { name: 'Airplane with differential thrust without rudder', model: 'rudderless_plane', image: 'airplane_norudder',
            motors: [[1, 0, 0, 0.3], [1, 0, 0, -0.3]], servos: [[1, PITCH, 100], [2, ROLL, 100], [3, ROLL, 100]], hasFlaps: true },
    };

    for (const [id, e] of Object.entries(EXPECTED)) {
        test(`preset ${id}: ${e.name}`, () => {
            const p = preset(+id);
            assert.ok(p, `id ${id} exists`);
            assert.equal(p.name, e.name);
            assert.deepEqual([p.enabled, p.legacy, p.platform, p.motorStopOnLow], [true, false, PLATFORM.AIRPLANE, true]);
            assert.deepEqual([p.model, p.image], [e.model, e.image]);
            assert.equal(p.hasFlaps, e.hasFlaps);
            assert.deepEqual(motorRules(p), e.motors);
            assert.deepEqual(servoRules(p), e.servos);
        });
    }

    test('ids are unique, 33 (the removed "Other" platform) stays unused, the new ones are in the airplane list', () => {
        const ids = mixer.getLegacyList().concat(mixer.getList()).map((p) => p.id);
        // getLegacyList and getList overlap (legacy and enabled); unique per object
        const all = [...new Set(mixer.getList().map((p) => p.id).concat(mixer.getLegacyList().map((p) => p.id)))];
        assert.equal(new Set(all).size, all.length);
        assert.ok(!ids.includes(33));
        const airplanes = mixer.getByPlatform(PLATFORM.AIRPLANE).map((p) => p.id);
        for (const id of [35, 36, 37]) assert.ok(airplanes.includes(id), `${id} selectable`);
    });

    test('the dropdown lists them next to their relatives', () => {
        const order = mixer.getByPlatform(PLATFORM.AIRPLANE).map((p) => p.id);
        assert.deepEqual(order, [8, 27, 35, 36, 14, 26, 28, 34, 29, 30, 37]);
    });

    test('mixer tab 2D image: the first rule of every servo has a number position (all enabled airplane presets)', () => {
        // tabs/mixer.js renderServoOutputImage: one number per servo, placed by the input of its first rule
        const placed = (input) => [ROLL, PITCH, YAW].includes(input);
        for (const p of mixer.getByPlatform(PLATFORM.AIRPLANE)) {
            const first = new Map();
            p.servoMixer.forEach((r) => { if (!first.has(r.getTarget())) first.set(r.getTarget(), r.getInput()); });
            const need = {};
            [...first.values()].filter(placed).forEach((i) => { need[i] = (need[i] || 0) + 1; });
            for (const [input, count] of Object.entries(need)) {
                const areas = p.imageOutputsNumbers.filter((a) => a.input === +input).length;
                assert.ok(areas >= Math.min(count, 1), `${p.name}: input ${input} has ${areas} positions for ${count} servos`);
            }
            assert.equal(p.imageOutputsNumbers.filter((a) => a.input === THROTTLE).length, 1, `${p.name}: motor position`);
        }
        // 35/36: the rudder number on the centre line behind the motor marker, in the rudder colour of preset 14
        for (const id of [35, 36]) {
            assert.deepEqual(preset(id).imageOutputsNumbers.filter((a) => a.input === YAW), [{ input: YAW, top: 130, left: 76, colour: '#00a6ff' }]);
        }
    });
});

/*
 * Builds per preset. Generator rules against the preset's servo mixer: one servo each, the
 * servo order may differ (provisional numbers follow the surface order), the rule weights
 * are the same in size, and within a servo the signs relate the same way (the absolute
 * sign is the servo's direction, which the wizard measures).
 */
const BUILDS = [
    [8, { tail: 'none', drive: 'pusher' }],
    [27, { tail: 'none', drive: 'twin' }],
    [35, { tail: 'wingRudder', drive: 'pusher' }],
    [36, { tail: 'wingRudder', drive: 'twin' }],
    [14, { tail: 'conventional', differential: 'none', drive: 'nose' }],
    [26, { tail: 'conventional', differential: 'none', drive: 'twin' }],
    [28, { tail: 'vtail', differential: 'none', drive: 'nose' }],
    [34, { tail: 'vtail', differential: 'none', drive: 'twin' }],
    [29, { tail: 'vtail', singleAileron: true, drive: 'nose' }],
    [30, { tail: 'noRudder', differential: 'none', drive: 'nose' }],
    [37, { tail: 'noRudder', differential: 'none', drive: 'twin' }],
];

function servoSignatures(rules) {
    const by = new Map();
    rules.forEach(([target, input, rate]) => { if (!by.has(target)) by.set(target, []); by.get(target).push([input, rate]); });
    return [...by.values()].map((list) => {
        const sorted = [...list].sort((a, b) => a[0] - b[0]);
        const ref = Math.sign(sorted[0][1]);
        return sorted.map(([input, rate]) => `${input}:${Math.abs(rate)}:${Math.sign(rate) * ref}`).join(' ');
    }).sort();
}

describe('wizard = preset for every enabled fixed-wing preset', () => {
    for (const [id, build] of BUILDS) {
        test(`preset ${id}: presetFor, servo rules and motor rules of the build equal js/model.js`, () => {
            assert.equal(presetFor(build), id);
            const g = generate(build);
            assert.ok(g.ok, JSON.stringify(g.problems));
            const r = buildMixer(g, g.surfaces.map((s) => ({ surface: s.id, measured: 1 })));
            assert.deepEqual(servoSignatures(r.rules.map((x) => [x.target, x.input, x.rate])), servoSignatures(servoRules(preset(id))));
            assert.deepEqual(motorRulesFor(build).map((m) => [m.throttle, m.roll, m.pitch, m.yaw]), motorRules(preset(id)));
        });
    }

    test('the builds cover every enabled fixed-wing preset', () => {
        assert.deepEqual(BUILDS.map(([id]) => id).sort((a, b) => a - b),
            mixer.getByPlatform(PLATFORM.AIRPLANE).map((p) => p.id).sort((a, b) => a - b));
    });
});

describe('presetFor: every fixed-wing build', () => {
    // tail -> [no twin, twin]; single aileron only changes the V-tail (29); a flying wing has none
    const TABLE = {
        none: [8, 27], wingRudder: [35, 36], conventional: [14, 26], noRudder: [30, 37], vtail: [28, 34],
    };
    for (const [tail, [single, twin]] of Object.entries(TABLE)) {
        test(`tail ${tail}`, () => {
            for (const drive of ['none', 'nose', 'pusher', 'mast', 'edf']) {
                assert.equal(presetFor({ tail, drive }), single, `${tail} ${drive}`);
                const singleAileron = presetFor({ tail, drive, singleAileron: true });
                assert.equal(singleAileron, tail === 'vtail' ? 29 : single, `${tail} ${drive} single aileron`);
            }
            assert.equal(presetFor({ tail, drive: 'twin' }), twin);
            assert.equal(presetFor({ tail, drive: 'twin', singleAileron: true }), twin);
        });
    }
});

describe('wizard: flying wing with rudder', () => {
    test('tail option and helper: both flying wing tails, nothing else', () => {
        assert.equal(TAIL.WING_RUDDER, 'wingRudder');
        assert.deepEqual(Object.values(TAIL).filter(isFlyingWing).sort(), ['none', 'wingRudder']);
        assert.equal(normalizeBuild({ tail: 'wingRudder' }).tail, 'wingRudder');
    });

    test('behaves as a flying wing: elevons, no flaps, butterfly, camber, differential or single aileron', () => {
        const b = normalizeBuild({ tail: 'wingRudder', ailerons: 0, flaps: 2, butterfly: true, camberFlaps: true, camberAilerons: true,
            differential: 'rules', singleAileron: true, drive: 'pusher' });
        assert.deepEqual([b.ailerons, b.flaps, b.butterfly, b.camberFlaps, b.camberAilerons, b.singleAileron, b.differential],
            [1, 0, false, false, false, false, DIFFERENTIAL.NONE]);
        assert.equal(b.channels.camber, undefined);
    });

    test('surfaces: elevons, then one rudder (yaw -100, as the conventional rudder), no elevator', () => {
        const { surfaces } = generate({ tail: 'wingRudder', ailerons: 2, aileronFactors: [60, 100] });
        assert.deepEqual(surfaces.map((s) => s.id), ['elevon1L', 'elevon2L', 'elevon1R', 'elevon2R', 'rudder']);
        const rudder = surfaces.find((s) => s.id === 'rudder');
        assert.deepEqual([rudder.role, rudder.kind, rudder.rules], ['rudder', 'side', [{ input: YAW, weight: -100 }]]);
        assert.equal(rudder.avatar.zone, 'fin');
        const conventional = generate({ tail: 'conventional' }).surfaces.find((s) => s.id === 'rudder');
        assert.deepEqual(rudder.rules, conventional.rules);
    });

    test('control checks: yaw right swings the rudder trailing edge right; roll and pitch as the flying wing', () => {
        const by = Object.fromEntries(controlChecks(generate({ tail: 'wingRudder', drive: 'twin' })).map((c) => [c.id, c.expected]));
        assert.deepEqual(Object.keys(by).sort(), ['pitchDown', 'rollLeft', 'rollRight', 'yawRight']);
        assert.deepEqual(by.yawRight, { rudder: 1 });
        assert.deepEqual(by.rollRight, { elevon1L: -1, elevon1R: 1 });
        assert.deepEqual(by.pitchDown, { elevon1L: -1, elevon1R: -1 });
    });

    test('identification: a rudder that moves left above middle gets rate -100, its rule stays yaw -100', () => {
        const g = generate({ tail: 'wingRudder' });
        const r = buildMixer(g, [{ surface: 'elevon1L', measured: 1 }, { surface: 'elevon1R', measured: 1 }, { surface: 'rudder', measured: -1 }]);
        assert.deepEqual(r.servos.map((s) => [s.index, s.rate]), [[1, 100], [2, 100], [3, -100]]);
        assert.deepEqual(r.rules.filter((x) => x.target === 3), [{ target: 3, input: YAW, rate: -100, speed: 0 }]);
    });

    test('motor rules: twin on any flying wing is +/-0.1, on a plane +/-0.3', () => {
        const yaw = (build) => motorRulesFor(build).map((m) => m.yaw);
        assert.deepEqual(yaw({ tail: 'none', drive: 'twin' }), [0.1, -0.1]);
        assert.deepEqual(yaw({ tail: 'wingRudder', drive: 'twin' }), [0.1, -0.1]);
        for (const tail of ['conventional', 'vtail', 'noRudder']) assert.deepEqual(yaw({ tail, drive: 'twin' }), [0.3, -0.3], tail);
    });

    test('texts in English and German', () => {
        assert.equal(en.servoWizardTailWingRudder.message, 'Rudder only (flying wing with rudder)');
        assert.equal(de.servoWizardTailWingRudder.message, 'nur Seitenruder (Nurflügel mit Seitenruder)');
    });

    test('page: the option is offered, flying wing checks use the helper', () => {
        const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');
        assert.match(tab, /opt\(TAIL\.WING_RUDDER, b\.tail, t\('servoWizardTailWingRudder'\)\)/);
        assert.doesNotMatch(tab, /[!=]== TAIL\.NONE/);
        const gen = readFileSync(new URL('../js/servoWizardGenerator.js', import.meta.url), 'utf8');
        assert.equal((gen.match(/[!=]== TAIL\.NONE/g) || []).length, 1, 'only in isFlyingWing');
    });

    test('2D avatar: no tail plane, one rudder at the end of the body (fin), arrow as the rudder moves', () => {
        const g = generate({ tail: 'wingRudder' });
        const groupOf = (svg) => svg.slice(svg.indexOf('data-surface="rudder"'), svg.indexOf('</g>', svg.indexOf('data-surface="rudder"')));
        const right = groupOf(renderAvatar(g.surfaces, { state: { rudder: { deflection: 1, label: 'S3' } } }));
        // view 400 wide, centre 200, rudder 8 wide; the body ends at y 286 (tail plane y 262 + depth 24), rudder from 284
        assert.deepEqual([...right.matchAll(/<rect x="([\d.]+)" y="([\d.]+)"/g)].map((m) => [+m[1], +m[2]]), [[196, 284]]);
        assert.match(right, />S3</);
        assert.equal((right.match(/▶/g) || []).length, 1);
        assert.ok(!right.includes('◀'));
        const left = groupOf(renderAvatar(g.surfaces, { state: { rudder: { deflection: -1 } } }));
        assert.equal((left.match(/◀/g) || []).length, 1);
        assert.ok(!left.includes('▶'));
        // same airframe as the flying wing without rudder: wings and body, no tail plane
        const airframe = (svg) => svg.slice(svg.indexOf('servo-wizard-airframe'), svg.indexOf('</g>'));
        const svg = renderAvatar(g.surfaces);
        assert.equal(airframe(svg), airframe(renderAvatar(generate({ tail: 'none' }).surfaces)));
        assert.equal((airframe(svg).match(/<path /g) || []).length, 3);
    });
});

describe('3D: rudder in a fin on the rear centre body', () => {
    const rudderOf = (d) => d.parts.find((p) => p.role === 'rudder');
    const descriptions = () => [
        ['preset 35', describePreset(preset(35))],
        ['preset 36', describePreset(preset(36))],
        ['build wingRudder', describeBuild({ tail: 'wingRudder', drive: 'twin' })],
        ['build wingRudder pusher', describeBuild({ tail: 'wingRudder', drive: 'pusher' })],
    ];
    const corners = (panel) => [panel.root.le, panel.root.te, panel.tip.le, panel.tip.te];
    // fin panels: vertical (up = +x) on the centre line
    const finPanels = (d) => d.airframe.filter((m) => m.type === 'panel' && m.up[0] === 1 && m.up[1] === 0 && m.root.le[0] === 0);

    test('one rudder part with one joint on the centre line, in the fin behind the wing root, label right of it', () => {
        for (const [name, d] of descriptions()) {
            assert.equal(d.type, 'flyingWing', name);
            assert.equal(d.style, 'wing', name);
            const r = rudderOf(d);
            assert.ok(r && r.movable, name);
            assert.deepEqual([r.id, r.kind, r.servo, r.label], ['rudder', 'side', 3, 'S3'], name);
            assert.equal(r.joints.length, 1, name);
            const [j] = r.joints;
            const hinge = [j.hinge.from, j.hinge.to];
            for (const p of hinge) assert.ok(Math.abs(p[0]) < 1e-9, `${name}: hinge on the centre line ${p}`);
            // wing root: leading edge z -0.17, trailing edge z 0.19; body end z 0.20
            for (const p of hinge) assert.ok(p[2] > 0.1 && p[2] < 0.2, `${name}: hinge on the rear body ${p}`);
            assert.ok(j.axis[1] > 0.9, `${name}: hinge nearly vertical, + = trailing edge right ${j.axis}`);
            // above the body (top of the body at its end y 0.014) and standing up
            assert.ok(j.meshes[0].root.te[1] > 0.03, `${name}: rudder above the body`);
            assert.ok(j.meshes[0].tip.te[1] > j.meshes[0].root.te[1] + 0.1, `${name}: rudder stands up`);
            assert.ok(r.labelAt[0] > 0, `${name}: label right of the fin`);
            const fin = finPanels(d);
            assert.ok(fin.length >= 2, `${name}: fixed fin in front of the rudder`);
            for (const panel of fin) assert.ok(Math.min(...corners(panel).map((p) => p[1])) >= 0.02 - 1e-9, `${name}: fin on top`);
        }
    });

    test('+1 swings the trailing edge to the right (yaw right), -1 to the left', () => {
        for (const [name, d] of descriptions()) {
            const [j] = rudderOf(d).joints;
            const te = j.meshes[0].tip.te;
            assert.ok(turn(te, j, jointAngle(j, 1)).x > te[0] + 0.01, `${name}: +1 right`);
            assert.ok(turn(te, j, jointAngle(j, -1)).x < te[0] - 0.01, `${name}: -1 left`);
        }
    });

    test('fin and rudder stay ahead of the pusher propeller at any deflection', () => {
        for (const d of [describePreset(preset(35)), describeBuild({ tail: 'wingRudder', drive: 'pusher' })]) {
            const prop = d.parts.find((p) => p.role === 'motor').rotor;
            const [j] = rudderOf(d).joints;
            const points = finPanels(d).flatMap(corners);
            for (const f of [-1, 0, 1]) points.push(...corners(j.meshes[0]).map((p) => turn(p, j, jointAngle(j, f)).toArray()));
            const aft = Math.max(...points.map((p) => p[2]));
            assert.ok(aft < prop.origin[2] - 0.02, `last fin point z ${aft}, propeller z ${prop.origin[2]}`);
        }
    });

    test('the winglets stay static; airframe of 35 = airframe of 8 plus the fin', () => {
        const d8 = describePreset(preset(8)), d35 = describePreset(preset(35));
        assert.deepEqual(d35.airframe.slice(0, d8.airframe.length), d8.airframe);
        const extra = d35.airframe.slice(d8.airframe.length);
        assert.ok(extra.length >= 2);
        assert.deepEqual(extra, finPanels(d35));
        assert.deepEqual(finPanels(d8), []);
        for (const part of d35.parts.filter((p) => p.movable)) {
            for (const j of part.joints) assert.ok(Math.abs(j.origin[0]) < 0.55, `${part.id}: nothing moves at the wing tips`);
        }
    });

    test('motion arrow for yaw right points right; the rudder is clickable from behind', () => {
        const model = createVehicleModel(describePreset(preset(35)), { labelTexture: stubTexture, labels: false });
        const yawRight = controlChecks(generate({ tail: 'wingRudder' })).find((c) => c.id === 'yawRight').expected;
        model.setMotionArrows(yawRight);
        const dir = v3([0, 1, 0]).applyQuaternion(model.object.getObjectByName('motion:rudder').quaternion);
        assert.ok(dir.x > 0.9, `${dir.toArray()}`);
    });

    test('movable parts: 35/36 elevons and rudder, 37 elevator and ailerons, no rudder; flying wings without yaw servo unchanged', () => {
        assert.deepEqual(movableIds(describePreset(preset(35))), ['elevonL', 'elevonR', 'rudder']);
        assert.deepEqual(movableIds(describePreset(preset(36))), ['elevonL', 'elevonR', 'rudder']);
        assert.deepEqual(movableIds(describeBuild({ tail: 'wingRudder' })), ['elevon1L', 'elevon1R', 'rudder']);
        const d37 = describePreset(preset(37));
        assert.deepEqual(movableIds(d37), ['aileron1L', 'aileron1R', 'elevator']);
        assert.equal(d37.style, 'trainer');
        assert.ok(d37.airframe.some((s) => s.type === 'panel' && s.up[0] === 1 && s.up[1] === 0), 'fin without rudder');
        for (const id of [8, 27]) assert.ok(!rudderOf(describePreset(preset(id))), `${id}: no rudder`);
        assert.ok(!rudderOf(describeBuild({ tail: 'none' })));
    });

    test('motors: 35 pusher on the centre line, 36 motor 1 left / 2 right behind the wing, 37 motor 1 left / 2 right in front', () => {
        const motors = (d) => d.parts.filter((p) => p.role === 'motor').map((p) => [p.motor, Math.sign(p.rotor.origin[0]), Math.sign(p.rotor.origin[2])]);
        assert.deepEqual(motors(describePreset(preset(35))), [[1, 0, 1]]);
        assert.deepEqual(motors(describePreset(preset(36))), [[1, -1, 1], [2, 1, 1]]);
        assert.deepEqual(motors(describePreset(preset(37))), [[1, -1, -1], [2, 1, -1]]);
    });
});
