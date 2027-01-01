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
import { cutLoose, emptyLcs, read } from './helpers/cut.mjs';
import * as THREE from 'three';
import * as G from '../js/servoWizardGenerator.js';
import { directionsFor } from '../js/servoWizardUi.js';
import { describeBuild } from '../js/vehicle3dModel.js';
import { createVehicleModel } from '../js/vehicle3dScene.js';

const tab = read('tabs/servoWizard.js');
const plain = (rules) => rules.map((r) => [r.target, r.input, r.rate]);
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
        const b = { ailerons: 1, free: [{ name: 'lights' }, { name: 'tow release' }] };
        const gf = G.generate(b);
        assert.deepEqual(gf.build.free.map((f) => f.channel), [8, 9]);
        const r = G.skipElements(gf, ['free1']);
        assert.deepEqual(r.functions, ['free2']);
        assert.deepEqual(G.radioChannelPlan(b, r.functions),
            [{ channel: 9, function: 'free2', name: 'tow release', control: 'proportional', high: 'follows' }]);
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

    test('flaps skipped: the camber switch and its conditions go, butterfly stays (ailerons)', () => {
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
            [[1, 32, 0], [3, 32, 0]]);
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
});

describe('skip: the page', () => {
    const g = G.generate(gearBuild);
    const html = { t: (key) => key, esc: String, surfaceName: (s) => s.id, warningP: (x) => `warning ${x}`, errorP: (x) => `error ${x}`, redoButton: () => '', abortButton: () => '', cliBlock: () => '' };

    test('review: skipped rows with undo; a skipped primary surface is told, not blocked; nothing left is', () => {
        const review = (skipped) => {
            const W = { gen: g, skipped, assignment: g.surfaces.map((s) => (skipped.includes(s.id) ? null : at(s.id))) };
            return cutLoose(tab, 'function contentReview(', { ...html, W, checkAssignment: G.checkAssignment, runGen: () => G.skipElements(g, skipped), plannedMixer: () => null, hasTilt: () => false, hasMotorStep: () => false,
                servoOutputs: () => ({ positions: g.surfaces.map((s, i) => ({ label: `S${i + 1}` })) }), reviewCells: (a) => [a?.surface], button: (action, label, cls, disabled) => `${action} ${disabled ? 'off' : 'on'}` })();
        };
        const two = review(['gear', 'elevator']);
        assert.deepEqual([...two.matchAll(/data-unskip="(\w+)"/g)].map((m) => m[1]), ['elevator', 'gear']);
        assert.match(two, /warning servoWizardSkippedPrimary/);
        assert.match(two, /to-control on/);
        assert.doesNotMatch(review(['gear']), /servoWizardSkippedPrimary/);
        assert.match(review(g.surfaces.map((s) => s.id)), /to-control off/);
    });

    test('the pick of the list is kept in the state: that one is skipped, nothing picked or clicked skips nothing', async () => {
        const W = { gen: g, assignment: [], pos: 0, skipped: [], selected: null, skipPick: '' };
        const { skip } = cutLoose(tab, 'const ACTIONS = {', { W, skipPicked: cutLoose(tab, 'function skipPicked(', { W, skipChoices: G.skipChoices, surfaceById: (id) => g.surfaces.find((s) => s.id === id), canSkip: () => true }) }, '\n};');
        await skip();
        assert.deepEqual(W.skipped, []);
        W.skipPick = 'gear';
        await skip();
        assert.deepEqual([W.skipped, W.skipPick], [['gear'], '']);
    });

    test('a new run starts without skipped elements', async () => {
        const W = { build: {}, ownMotorRules: [], skipped: ['gear'], skipPick: 'rudder', assignment: [at('elevator')] };
        const nothing = async () => {};
        await cutLoose(tab, 'const ACTIONS = {', { W, outputOff: () => false, requireRunProfile: nothing, requireMotorRules() {}, motorPlanFor: () => ({ outputs: 1 }), motorCount: () => 1, bootedWithMore: () => false,
            manualMode: { sync: nothing }, beginSession: nothing, saveRun() {}, startWatchdog() {}, gotoPosition: nothing }, '\n};').start();
        assert.deepEqual([W.skipped, W.skipPick, W.assignment, W.page], [[], '', [], 'identify']);
        W.skipped = ['gear'];
        cutLoose(tab, 'function resetRun(', { W, freshVtol: () => ({}) })();
        assert.deepEqual(W.skipped, []);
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

    test('every camera click on tilt is refused (duplicate, pan and roll missing)', () => {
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


    test('page: answers in camera words, left before right, an axis another servo has is locked, the button names its axis', () => {
        const env = { ...G, directionsFor, t: (key) => key, esc: String, surfaceName: (s) => s.id, W: { gen: g3, pos: 5, skipped: [], assignment: [null, null, null, null, at('gimbalroll')] },
            surfaceById: (id) => g3.surfaces.find((s) => s.id === id) };
        env.GIMBAL_DIRECTIONS = cutLoose(tab, 'const GIMBAL_DIRECTIONS = ', env, ';\n');
        env.dirsFor = cutLoose(tab, 'const dirsFor = ', env, ';\n');
        env.dirButtons = cutLoose(tab, 'function dirButtons(', env);
        const answers = cutLoose(tab, 'function identifyAnswer(', env)(env.surfaceById('gimbaltilt'), true);
        const buttons = [...answers.matchAll(/class="([^"]*)" data-dir="(-?1)" data-dir-surface="gimbal(\w+)">servoWizardDirCamera(\w+)</g)];
        assert.deepEqual(buttons.map(([, cls, value, axis, word]) => [axis, +value, word, cls.includes('is-disabled')]),
            [['tilt', 1, 'Up', false], ['tilt', -1, 'Down', false], ['pan', -1, 'Left', false], ['pan', 1, 'Right', false], ['roll', -1, 'RollLeft', true], ['roll', 1, 'RollRight', true]]);
        // the review names the direction in the same words
        assert.deepEqual(cutLoose(tab, 'function reviewCells(', env)(at('gimbalpan', -1), env.surfaceById('gimbalpan')), ['gimbalpan', 'servoWizardDirCameraLeft', 'servoWizardReversed']);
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
