#!/usr/bin/env node
/**
 * Servo wizard: skipping an element in the identification step (not installed yet, e.g. the
 * landing gear), and the gimbal answered as one camera (axis and direction in one answer).
 * Expected rules are written by hand from the generator's conventions (js/servoWizardGenerator.js
 * header) and the firmware's mixer inputs (inav maintenance-10.x src/main/flight/servos.h:27-86):
 *   STABILIZED_PITCH 1, STABILIZED_YAW 2, RC_CH5 8 (CH8 = 11), RC_CH9 15 (CH10 = 16),
 *   FEATURE_FLAPS 14, STABILIZED_ROLL_PLUS 23, STABILIZED_ROLL_MINUS 24.
 * Servo range: servos.c:159-183 (min / max target of all rules), getServoCount 1 + max - min.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import * as G from '../js/servoWizardGenerator.js';
import { describeBuild } from '../js/vehicle3dModel.js';
import { createVehicleModel } from '../js/vehicle3dScene.js';

const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');
const plain = (rules) => rules.map((r) => [r.target, r.input, r.rate]);
const emptyLcs = () => Array.from({ length: 64 }, () => ({ ...G.EMPTY_LOGIC_CONDITION }));
const at = (surface, measured = 1) => ({ surface, seen: measured, measured });

// one aileron per wing (differential by rules, ratio 0.6), conventional tail, landing gear on CH8
const gearBuild = { ailerons: 1, tail: 'conventional', drive: 'nose', gear: true };

describe('skip: surfaces, channels, radio plan', () => {
    const g = G.generate(gearBuild);

    test('build order of the example (provisional servo = position + 1)', () => {
        assert.deepEqual(g.surfaces.map((s) => s.id), ['aileron1L', 'aileron1R', 'elevator', 'rudder', 'gear']);
        assert.deepEqual(g.build.channels, { gear: 8 });
    });

    test('the skipped element is gone from the surfaces, the build keeps it', () => {
        const r = G.skipElements(g, ['gear']);
        assert.deepEqual(r.surfaces.map((s) => s.id), ['aileron1L', 'aileron1R', 'elevator', 'rudder']);
        assert.deepEqual(r.skipped, ['gear']);
        assert.equal(r.servoCount, 5, 'the outputs of the run stay');
        assert.equal(r.build.gear, true, 'next run offers it again');
        assert.equal(r.ruleCount, 2 + 2 + 1 + 1);
    });

    test('unknown ids are ignored; nothing skipped is the plain run', () => {
        const r = G.skipElements(g, ['nope']);
        assert.deepEqual(r.skipped, []);
        assert.equal(r.surfaces.length, 5);
        assert.deepEqual(r.functions, ['gear']);
    });

    test('the gear channel is left out of the radio plan', () => {
        assert.deepEqual(G.radioChannelPlan(gearBuild), [{ channel: 8, function: 'gear', control: 'switch2', high: 'extended' }]);
        const r = G.skipElements(g, ['gear']);
        assert.deepEqual(r.functions, []);
        assert.deepEqual(G.radioChannelPlan(gearBuild, r.functions), []);
    });

    test('no check of a skipped element on the check page', () => {
        assert.deepEqual(G.controlChecks(g).map((c) => c.id), ['rollRight', 'rollLeft', 'pitchDown', 'yawRight', 'gear']);
        assert.deepEqual(G.controlChecks(G.skipElements(g, ['gear'])).map((c) => c.id), ['rollRight', 'rollLeft', 'pitchDown', 'yawRight']);
        // a skipped surface is never moved by a check
        const roll = G.controlChecks(G.skipElements(g, ['aileron1L'])).find((c) => c.id === 'rollRight');
        assert.deepEqual(roll.expected, { aileron1R: 1 });
    });

    test('wing spoilers: the channel stays while one side is left', () => {
        const b = { ailerons: 1, spoilers: 'wing' };
        const gs = G.generate(b);
        assert.deepEqual(gs.build.channels, { spoiler: 8 });
        assert.deepEqual(G.skipElements(gs, ['spoilerL']).functions, ['spoiler']);
        assert.deepEqual(G.skipElements(gs, ['spoilerL', 'spoilerR']).functions, []);
    });

    test('free channels: only the skipped one is left out, the names keep their numbers', () => {
        const b = { ailerons: 1, free: [{ name: 'Licht' }, { name: 'Schleppkupplung' }] };
        const gf = G.generate(b);
        assert.deepEqual(gf.build.free.map((f) => f.channel), [8, 9]);
        const r = G.skipElements(gf, ['free1']);
        assert.deepEqual(r.functions, ['free2']);
        assert.deepEqual(G.radioChannelPlan(b, r.functions),
            [{ channel: 9, function: 'free2', name: 'Schleppkupplung', control: 'proportional', high: 'follows' }]);
    });
});

describe('skip: final mixer', () => {
    const g = G.generate(gearBuild);
    const rg = G.skipElements(g, ['gear']);
    // aileron L: up input ROLL_MINUS -100, down ROLL_PLUS -60; R: ROLL_PLUS 100, ROLL_MINUS 60;
    // elevator PITCH -100; rudder YAW -100
    const ailL = (t) => [[t, 24, -100], [t, 23, -60]];
    const ailR = (t) => [[t, 23, 100], [t, 24, 60]];

    test('gear servo not there (nothing moved on servo 5): no rule, no endpoints, other servos unchanged', () => {
        const a = [at('aileron1L'), at('aileron1R'), at('elevator', -1), at('rudder'), null];
        assert.deepEqual(G.checkAssignment(g.surfaces, a).map((p) => p.code), ['SURFACE_MISSING'], 'without skip: blocked');
        const m = G.buildMixer(rg, a);
        assert.deepEqual(m.problems, []);
        assert.deepEqual(plain(m.rules), [...ailL(1), ...ailR(2), [3, 1, -100], [4, 2, -100]]);
        assert.deepEqual(m.servos.map((s) => [s.index, s.rate]), [[1, 100], [2, 100], [3, -100], [4, 100]]);
        assert.ok(!m.rules.some((r) => r.placeholder));
    });

    test('nothing on servo 1: a rule that never moves keeps the lowest servo, so no output moves to another pad', () => {
        const a = [null, at('aileron1L'), at('aileron1R'), at('elevator', -1), at('rudder')];
        const m = G.buildMixer(rg, a);
        assert.deepEqual(plain(m.rules), [[1, 14, 1], ...ailL(2), ...ailR(3), [4, 1, -100], [5, 2, -100]]);
        assert.equal(m.rules[0].condition, -1);
        assert.equal(m.rules[0].speed, 0);
        // servo range as the firmware computes it: 1..5, as with the provisional mixer
        const targets = m.rules.map((r) => r.target);
        assert.deepEqual([Math.min(...targets), Math.max(...targets)], [1, 5]);
        // no endpoints for the empty output
        assert.deepEqual(m.servos.map((s) => s.index), [2, 3, 4, 5]);
    });

    test('an assignment to a skipped element is refused', () => {
        const a = [at('aileron1L'), at('aileron1R'), at('elevator'), at('rudder'), at('gear')];
        assert.deepEqual(G.buildMixer(rg, a).problems.map((p) => p.code), ['UNKNOWN_SURFACE']);
    });

    test('every element skipped: no rules at all (the review blocks that)', () => {
        const all = G.skipElements(g, g.surfaces.map((s) => s.id));
        assert.deepEqual(all.surfaces, []);
        assert.deepEqual(G.buildMixer(all, [null, null, null, null, null]).rules, []);
        assert.match(tab, /errors\.length > 0 \|\| nothingLeft/);
    });
});

describe('skip: logic conditions', () => {
    test('motor mast skipped: no motor lock', () => {
        const g = G.generate({ ailerons: 1, drive: 'mast' });
        assert.deepEqual(g.surfaces.map((s) => s.id).at(-1), 'mast');
        assert.equal(G.planLogicConditions(g.build, emptyLcs(), null).conditions.length, 4); // MOTOR_LOCK.COUNT
        const r = G.skipElements(g, ['mast']);
        assert.equal(r.lcBuild.motorLock, false);
        assert.deepEqual(G.planLogicConditions(r.lcBuild, emptyLcs(), null).conditions, []);
        assert.deepEqual(r.functions, []);
    });

    test('flaps skipped: the camber switch and its conditions go, butterfly stays (ailerons, elevator)', () => {
        const b = { ailerons: 1, flaps: 1, butterfly: true, camberFlaps: true, fullSpanAilerons: true };
        const g = G.generate(b);
        assert.deepEqual(g.build.channels, { camber: 8, butterfly: 9 });
        // camber three, butterfly, helpers notButterfly / speed / thermal / mid, failsafe gate
        assert.equal(G.planLogicConditions(g.build, emptyLcs(), null).conditions.length, 9);
        const r = G.skipElements(g, ['flap1L', 'flap1R']);
        assert.deepEqual(r.functions, ['butterfly']);
        const lc = G.planLogicConditions(r.lcBuild, emptyLcs(), null);
        // NOT(FLIGHT IS_FAILSAFE) first, then butterfly on it
        assert.deepEqual(lc.conditions, [
            { index: 1, enabled: 1, activatorId: -1, operation: 12, operandAType: 2, operandAValue: 24, operandBType: 0, operandBValue: 0, flags: 0 },
            { index: 0, enabled: 1, activatorId: 1, operation: 2, operandAType: 1, operandAValue: 9,
                operandBType: 0, operandBValue: 1666, flags: 0, role: 'butterfly' }]);
        assert.deepEqual(lc.ruleConditions, { butterfly: 0 });
        // the remaining butterfly rules get that condition
        const a = [at('aileron1L'), null, at('aileron1R'), null, at('elevator'), at('rudder')];
        const m = G.buildMixer(r, a, { conditions: lc.ruleConditions });
        assert.deepEqual(m.rules.filter((x) => x.input === G.SW_INPUT.MAX).map((x) => [x.target, x.rate, x.condition]),
            [[1, 32, 0], [3, 32, 0], [5, -4, 0]]);
        assert.deepEqual(G.radioChannelPlan(b, r.functions), [{ channel: 9, function: 'butterfly', control: 'switch2', high: 'on' }]);
    });

    test('flaps kept, both ailerons skipped: camber stays, the middle condition too (full span on the flaps)', () => {
        const g = G.generate({ ailerons: 1, flaps: 1, butterfly: false, camberFlaps: true, fullSpanAilerons: true });
        const r = G.skipElements(g, ['aileron1L', 'aileron1R']);
        assert.deepEqual(r.functions, ['camber']);
        const roles = G.planLogicConditions(r.lcBuild, emptyLcs(), null).roles;
        assert.deepEqual(Object.keys(roles).sort(), ['camberMid', 'camberSpeed', 'camberThermal']);
    });
});

describe('skip: choices and the note on primary surfaces', () => {
    const g = G.generate(gearBuild);

    test('skippable: not skipped and not identified on another servo', () => {
        const a = [at('aileron1L')];
        assert.deepEqual(G.skipChoices(g.surfaces, a, 1, ['gear']), ['aileron1R', 'elevator', 'rudder']);
        assert.deepEqual(G.skipChoices(g.surfaces, a, 0, []), ['aileron1L', 'aileron1R', 'elevator', 'rudder', 'gear']);
    });

    test('primary surfaces skipped are named; options are not', () => {
        assert.deepEqual(G.skipElements(g, ['gear']).primaryMissing, []);
        assert.deepEqual(G.skipElements(g, ['gear', 'elevator', 'aileron1R']).primaryMissing, ['aileron1R', 'elevator']);
        const wing = G.generate({ tail: 'none', ailerons: 1 });
        assert.deepEqual(G.skipElements(wing, ['elevon1L']).primaryMissing, ['elevon1L']);
        const vt = G.generate({ tail: 'vtail', ailerons: 1 });
        assert.deepEqual(G.skipElements(vt, ['vtailR']).primaryMissing, ['vtailR']);
        assert.deepEqual([...G.PRIMARY_ROLES].sort(), ['aileron', 'elevator', 'elevon', 'rudder', 'vtail']);
    });

    test('review: note in the warning style, not blocking; skipped rows with undo', () => {
        assert.match(tab, /const warningP = \(html\) => `<p class="servo-wizard-warning note note_spacer">\$\{html\}<\/p>`;/);
        assert.match(tab, /\? warningP\(t\('servoWizardSkippedPrimary'/);
        assert.match(tab, /data-unskip="\$\{id\}">\$\{t\('servoWizardUnskip'\)\}/);
    });

    test('store: the result records the skipped elements, the radio plan leaves their channels out', () => {
        assert.match(tab, /radio: \{ channels: radioChannelPlan\(W\.build, runGen\(\)\.functions\), checked \}/);
        assert.match(tab, /skipped: runGen\(\)\.skipped \}\);/);
        // labels and servos of the result come from the assignment only: a skipped element has none
        assert.match(tab, /W\.assignment\.forEach\(\(a, p\) => \{\n\s+if \(!a\) return;\n\s+labels\[a\.surface\]/);
    });

    test('a new run starts without skipped elements', () => {
        assert.match(tab, /W\.assignment = \[\];\n\s+W\.skipped = \[\];\n\s+W\.skipPick = '';/);
        assert.match(tab, /assignment: \[\], skipped: \[\], skipPick: '',/);
    });

    // Every action redraws the page before it runs (guarded): a list read from the DOM then
    // gave its first entry, and "Skip element" left out an elevon instead of the picked gear
    test('the skip list: the pick is kept in the state, nothing picked skips nothing', () => {
        assert.match(tab, /\$view\.on\('change\.servoWizard', '\[data-skip\]', function \(\) \{\n\s+W\.skipPick = \$\(this\)\.val\(\);/);
        assert.match(tab, /skip: async \(\) => \{\n\s+const \{ id \} = skipPicked\(\);\n\s+if \(!id\) return;\n\s+W\.skipPick = '';/);
        assert.match(tab, /options\(skipId, \[\['', '–'\], \.\.\.skippable/);
        assert.doesNotMatch(tab, /\$\('#servo-wizard-skip'\)\.val\(\)/);
    });
});

describe('gimbal: one camera, the answer names axis and direction', () => {
    const b3 = { ailerons: 1, gimbal: { axes: 3, source: 'rc' } };
    const g3 = G.generate(b3);

    test('three axes on RC channels 8, 9, 10, after the tail', () => {
        assert.deepEqual(g3.surfaces.map((s) => s.id).slice(4), ['gimbaltilt', 'gimbalpan', 'gimbalroll']);
        assert.deepEqual(g3.build.channels, { gimbalTilt: 8, gimbalPan: 9, gimbalRoll: 10 });
    });

    test('all axes open at first; an axis another servo has is locked, the own one is not', () => {
        assert.deepEqual(G.gimbalAxisChoices(g3.surfaces, [], 4), [
            { surface: 'gimbaltilt', axis: 'tilt', taken: false },
            { surface: 'gimbalpan', axis: 'pan', taken: false },
            { surface: 'gimbalroll', axis: 'roll', taken: false }]);
        const a = [];
        a[4] = at('gimbalroll');
        assert.deepEqual(G.gimbalAxisChoices(g3.surfaces, a, 5).map((c) => c.taken), [false, false, true]);
        assert.deepEqual(G.gimbalAxisChoices(g3.surfaces, a, 4).map((c) => c.taken), [false, false, false]);
    });

    test('three gimbal servos answered with the axis buttons: review without errors, one rule each', () => {
        const a = [at('aileron1L'), at('aileron1R'), at('elevator', -1), at('rudder'),
            at('gimbalroll'), at('gimbaltilt', -1), at('gimbalpan')];
        assert.deepEqual(G.checkAssignment(g3.surfaces, a), []);
        const m = G.buildMixer(g3, a);
        assert.deepEqual(plain(m.rules).slice(-3), [[5, 16, 100], [6, 11, 100], [7, 15, 100]]);
        assert.deepEqual(m.servos.slice(-3).map((s) => [s.index, s.rate]), [[5, 100], [6, -100], [7, 100]]);
    });

    test('the former failure: every camera click on tilt is refused (duplicate, pan and roll missing)', () => {
        const a = [at('aileron1L'), at('aileron1R'), at('elevator'), at('rudder'), at('gimbaltilt'), at('gimbaltilt'), at('gimbaltilt')];
        assert.deepEqual(G.checkAssignment(g3.surfaces, a).map((p) => p.code).sort(),
            ['DUPLICATE_SURFACE', 'SURFACE_MISSING', 'SURFACE_MISSING']);
    });

    test('two axes: tilt and pan (stabilised: tilt and roll)', () => {
        const g2 = G.generate({ ailerons: 1, gimbal: { axes: 2, source: 'rc' } });
        assert.deepEqual(G.gimbalAxisChoices(g2.surfaces, [], 4).map((c) => c.axis), ['tilt', 'pan']);
        const gs = G.generate({ ailerons: 1, gimbal: { axes: 2, source: 'stabilize' } });
        assert.deepEqual(G.gimbalAxisChoices(gs.surfaces, [], 4).map((c) => c.axis), ['tilt', 'roll']);
    });

    test('one axis skipped: not offered, its channel not in the radio plan, the other two map without errors', () => {
        const r = G.skipElements(g3, ['gimbalroll']);
        assert.deepEqual(G.gimbalAxisChoices(g3.surfaces, [], 4, ['gimbalroll']).map((c) => c.axis), ['tilt', 'pan']);
        assert.deepEqual(r.functions, ['gimbalTilt', 'gimbalPan']);
        assert.deepEqual(G.radioChannelPlan(b3, r.functions).map((c) => c.channel), [8, 9]);
        const a = [at('aileron1L'), at('aileron1R'), at('elevator'), at('rudder'), at('gimbalpan'), at('gimbaltilt'), null];
        assert.deepEqual(G.buildMixer(r, a).problems, []);
    });

    test('page: answers in camera words, left before right, locked axes disabled, the button names its axis', () => {
        const dirs = tab.slice(tab.indexOf('const GIMBAL_DIRECTIONS'), tab.indexOf('const dirsFor'));
        assert.match(dirs, /tilt: \[\[1, 'servoWizardDirCameraUp'\], \[-1, 'servoWizardDirCameraDown'\]\]/);
        assert.match(dirs, /pan: \[\[-1, 'servoWizardDirCameraLeft'\], \[1, 'servoWizardDirCameraRight'\]\]/);
        assert.match(dirs, /roll: \[\[-1, 'servoWizardDirCameraRollLeft'\], \[1, 'servoWizardDirCameraRollRight'\]\]/);
        assert.match(tab, /dirButtons\(g, held && !c\.taken\)/);
        assert.match(tab, /\$\{enabled \? '' : ' is-disabled'\}/);
        assert.match(tab, /const surface = \$\(this\)\.attr\('data-dir-surface'\) \|\| W\.selected;/);
        // the review names the gimbal direction in the same words
        assert.match(tab, /dirsFor\(surface\)\.find\(\(d\) => d\[0\] === a\.seen\)/);
    });
});

describe('gimbal: click volume in the 3D model', () => {
    const build = { ailerons: 1, gimbal: { axes: 3, source: 'rc' } };
    const stubTexture = () => new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);

    test('one invisible volume on the outer part, no edges, never marked, not drawn', () => {
        const d = describeBuild(build);
        const hits = d.parts.flatMap((p) => (p.meshes || []).filter((m) => m.material === 'hit').map(() => p.id));
        assert.deepEqual(hits, ['gimbalpan']);
        const model = createVehicleModel(d, { labelTexture: stubTexture, labels: false });
        const mesh = model.parts.get('gimbalpan').meshes.find((m) => m.userData.hit);
        assert.ok(mesh);
        assert.equal(mesh.material.colorWrite, false);
        assert.equal(mesh.material.opacity, 0);
        assert.equal(mesh.children.length, 0, 'no edge lines');
        model.setMarked(['gimbalpan']);
        assert.equal(mesh.children.length, 0, 'no mark shell');
    });

    test('a click beside the small parts still finds the gimbal', () => {
        const model = createVehicleModel(describeBuild(build), { labelTexture: stubTexture, labels: false });
        const camera = new THREE.PerspectiveCamera(40, 1.5, 0.01, 100);
        model.frame(camera, [0, -1, 0.0001]); // from below
        camera.updateMatrixWorld(true);
        model.object.updateMatrixWorld(true);
        // the camera body (tilt, 0.03 wide), 0.042 to the side: beside every visible gimbal part
        // (pan bracket and roll plate 0.05 wide), inside the volume (0.1 wide)
        const cam = new THREE.Box3().setFromObject(model.parts.get('gimbaltilt').meshes[0]).getCenter(new THREE.Vector3());
        const ndc = cam.clone().add(new THREE.Vector3(0.042, 0, 0)).project(camera);
        assert.equal(model.pick({ x: ndc.x, y: ndc.y }, camera), 'gimbalpan');
    });
});
