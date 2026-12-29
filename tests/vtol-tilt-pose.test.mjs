/*
 * Where the tilt servos of a tilt rotor stand: in the hover profile as the firmware mixes the rules,
 * on the check page of the servo wizard (servos and 3D model) and on its tilt page (3D model).
 * Angles in degrees away from vertical, + = thrust to the nose, by hand from the positions the user
 * sets: middle 45, vertical at 80 % of the rear half of the travel, so that half spans 45 / 0.8 =
 * 56.25 degrees and the front half 45.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cut, cutLoose, read } from './helpers/cut.mjs';
import { startBuild } from '../js/servoWizardGenerator.js';
import { generateBuild, vtolChecks, tiltPositions, TILT_POSITIONS } from '../js/vtolBuild.js';
import { ControlPose, poseTargets } from '../js/servoWizardSession.js';
import { firmwareServo } from './helpers/firmwareServo.mjs';

const angle = (u) => (u >= 0 ? 45 * u + 45 : 56.25 * u + 45);
// Most a tilt servo may swing away from vertical in hover, at full stabilized yaw
const YAW_LIMIT_DEG = 9.9;
const MAX = 29;
const MIXER_TRANSITION = 38;
const STABILIZED_YAW = 2;

const BUILDS = {
    'tiltY3': { preset: 38 },
    'tiltQuad': { preset: 39 },
    'tiltQuad, rear pushers tilting back': { preset: 39, motors: { rearL: { prop: 'pusher', tilt: 'backward' }, rearR: { prop: 'pusher', tilt: 'backward' } } },
    'tiltQuad, only the rear pushers tilt': { preset: 39, motors: { frontL: { tilt: 'none' }, frontR: { tilt: 'none' }, rearL: { prop: 'pusher', tilt: 'backward' }, rearR: { prop: 'pusher', tilt: 'backward' } } },
    'quadPusher': { preset: 45 },
};
function generated({ preset, motors }) {
    const build = startBuild(null, preset);
    if (motors) build.vtol.motors = motors;
    return generateBuild(build);
}
const hoverTilts = (g) => g.vtol.profiles[1].surfaces.filter((s) => s.role === 'motorTilt');

test('hover: the firmware swings a tilt motor at most the yaw limit about vertical, the check page drives it there', () => {
    // a tilt servo as the SITL run: horizontal 1960, middle 1500, vertical 1120 (80 % of the rear
    // half), rear endpoint 1025; that half, 475 us, spans 56.25 degrees. MAX is 500, MIXER_TRANSITION
    // 0 outside the transition, STABILIZED_YAW ends at +-400 in a multirotor profile (pid.c getPidSumLimit).
    const cfg = { min: 1025, middle: 1500, max: 1960, rate: 100 };
    const deg = (us) => (us - 1120) / 475 * 56.25;
    for (const [name, build] of Object.entries(BUILDS)) {
        const g = generated(build);
        const tilts = hoverTilts(g);
        if (name === 'quadPusher') {
            assert.equal(tilts.length, 0, 'the quadplane has no tilting motor');
            continue;
        }
        assert.ok(tilts.length >= 2, name);
        for (const s of tilts) {
            const us = (inputs) => firmwareServo(cfg, s.rules.map((r) => [r.input, r.weight]), { [MAX]: 500, [MIXER_TRANSITION]: 0, ...inputs });
            assert.equal(us({}), 1120, `${name} ${s.id}: vertical in hover`);
            for (const yaw of [-400, 400]) {
                const off = Math.abs(deg(us({ [STABILIZED_YAW]: yaw })));
                assert.ok(off <= YAW_LIMIT_DEG + 1e-9, `${name} ${s.id} yaw ${yaw}: ${off} degrees`);
                assert.ok(off >= 9.8, `${name} ${s.id} yaw ${yaw}: ${off} degrees, yaw still has authority`);
            }
            const mixer = { rules: s.rules.map((r) => ({ target: 5, input: r.input, rate: r.weight })), servos: [{ index: 5, ...cfg, tilt: true }] };
            for (const check of vtolChecks(g).filter((c) => c.profile)) {
                // the inputs of a check are stick fractions, the firmware's are of 500
                const inputs = Object.fromEntries(Object.entries(check.inputs).map(([input, v]) => [input, v * 500]));
                assert.equal(poseTargets(mixer, check.inputs)[0].us, Math.round(us(inputs)), `${name} ${s.id} ${check.id}: the check page drives the servo as the firmware`);
            }
        }
    }
    // tiltY3 left, by hand: yaw right, stick -0.8 = -400 of 500: 400 x 22 % = 88 of 500 on the rear half
    // of 475 us = 83.6 us forward of 1120
    const g = generated(BUILDS.tiltY3);
    const left = hoverTilts(g).find((s) => s.id === 'tilt_frontL');
    const mixer = { rules: left.rules.map((r) => ({ target: 5, input: r.input, rate: r.weight })), servos: [{ index: 5, ...cfg, tilt: true }] };
    assert.deepEqual(Object.fromEntries(vtolChecks(g).filter((c) => c.profile).map((c) => [c.id, poseTargets(mixer, c.inputs)[0].us])),
        { hoverRollRight: 1120, hoverPitchDown: 1120, hoverYawRight: 1204 });
});

test('check page: a tilt servo goes straight to its position, only the surfaces start from neutral', async () => {
    const writes = [];
    const io = { isArmed: async () => false, writeServoConfig: async (index, { middle, rate }) => { writes.push([index, middle, rate]); } };
    const servos = [{ index: 1, min: 1000, middle: 1500, max: 2000, rate: 100 }, { index: 5, min: 1025, middle: 1500, max: 1960, rate: 100, tilt: true }];
    const pose = new ControlPose(io, servos, { offset: 175, sleep: async () => { writes.push('neutral'); } });
    const rules = [{ target: 1, input: 0, rate: 50 }, { target: 5, input: MAX, rate: -80 }];
    await pose.show({ rules }, { 0: 1 });
    assert.deepEqual(writes, [[1, 1500, 0], 'neutral', [1, 1675, 0], [5, 1120, 0]]);
    writes.length = 0;
    await pose.show({ rules: [] }, {}); // a position at the middle is written too, it stood elsewhere
    assert.deepEqual(writes, [[1, 1500, 0], 'neutral', [5, 1500, 0]]);
});

test('check page: every hover check starts from the hover position, airplane checks from the airplane position', () => {
    for (const [name, build] of Object.entries(BUILDS)) {
        const g = generated(build);
        const tiltIds = hoverTilts(g).map((s) => s.id);
        for (const check of vtolChecks(g)) {
            const at = tiltPositions(g, check);
            assert.deepEqual(Object.keys(at).sort(), [...tiltIds].sort(), `${name} ${check.id}`);
            Object.entries(at).forEach(([id, u]) => {
                const deg = angle(u);
                if (!check.profile) assert.equal(deg, 90, `${name} ${check.id} ${id}: airplane`);
                else if (check.id !== 'hoverYawRight') assert.equal(deg, 0, `${name} ${check.id} ${id}: vertical`);
                else assert.ok(Math.abs(deg) > 5 && Math.abs(deg) <= YAW_LIMIT_DEG, `${name} ${check.id} ${id}: ${deg} degrees about vertical`);
            });
        }
    }
    // tiltY3, yaw right (stick at 0.8 = 400 of 500): the left motor forward, the right one back
    const g = generated(BUILDS.tiltY3);
    const yaw = tiltPositions(g, vtolChecks(g).find((c) => c.id === 'hoverYawRight'));
    assert.deepEqual(Object.fromEntries(Object.entries(yaw).map(([id, u]) => [id, Math.round(angle(u) * 100) / 100])),
        { tilt_frontL: 9.9, tilt_frontR: -9.9 });
});

test('the wizard shows the tilt servos of a check where they are driven, the arrows which way they move', () => {
    const wizard = read('tabs/servoWizard.js');
    const g = generated(BUILDS.tiltY3);
    const W = { page: 'control', ctrl: 'hoverPitchDown', gen: g, assignment: [] };
    const modelState = cutLoose(wizard, 'function modelState() {', { W, surfaceLabels: () => ({}), runChecks: () => vtolChecks(g), runGen: () => g,
        checkDeflections: (surfaces, expected, amount) => Object.fromEntries(surfaces.map((s) => [s.id, (expected[s.id] ?? 0) * amount])),
        tiltPositions, SHOW_DEFLECTION: 1, FIRST_SERVO: 1 });
    const tilts = (st) => [st.deflections.tilt_frontL, st.deflections.tilt_frontR];
    assert.deepEqual(tilts(modelState()), [-0.8, -0.8]);
    W.ctrl = 'rollRight';
    assert.deepEqual(tilts(modelState()), [1, 1]);
    W.ctrl = 'hoverYawRight';
    assert.deepEqual(tilts(modelState()).map((u) => Math.round(u * 1000) / 1000), [-0.624, -0.976]);

    // arrows: yaw right swings the left motor forward (+, to the airplane position) and the right
    // one back, though both stand behind 45 degrees; in a check that does not move them, none
    const arrows = (ctrl) => { W.ctrl = ctrl; const { arrows: a } = modelState(); return [a.tilt_frontL, a.tilt_frontR]; };
    assert.deepEqual(arrows('hoverYawRight'), [1, -1]);
    assert.deepEqual(arrows('hoverPitchDown'), [0, 0]);
    assert.deepEqual(arrows('rollRight'), [0, 0]);
    assert.deepEqual(modelState().arrows.aileron1L, -1, 'the surfaces of an airplane check keep theirs');
});

test('viewer: the arrows have a map of their own, not the deflections', () => {
    const viewer = read('js/vehicle3dViewer.js');
    let shown;
    const model = { resetDeflections: () => {}, setDeflection: () => {}, setMarked: () => {}, setLabelsVisible: () => {}, setMotionArrows: (m) => { shown = m; } };
    const env = { model, view: 'front', canvas: { style: {}, classList: { toggle: () => {} } }, applyLabels: () => {}, pickMode: false, state: null };
    const applyState = cutLoose(viewer, 'function applyState() {', env, '\n    }');
    const deflections = { tilt_frontL: -0.624, tilt_frontR: -0.976 };
    env.state = { deflections, arrows: { tilt_frontL: 1, tilt_frontR: -1 } };
    applyState();
    assert.deepEqual(shown, { tilt_frontL: 1, tilt_frontR: -1 });
    env.state = { deflections };
    applyState();
    assert.equal(shown, null);
});

test('tilt page: the model follows the position the servos are held in', () => {
    const page = read('tabs/servoWizardVtol.js');
    const W = { vtol: { tilt: { tilt_frontL: {}, tilt_frontR: {} }, shown: null, unlocked: null } };
    const deflections = cut(page, 'function tiltModelDeflections() {', { W, TILT_POSITIONS });
    assert.deepEqual(deflections(), {}, 'nothing held: at rest');
    for (const [shown, u] of [['horizontal', 1], ['middle', 0], ['vertical', -0.8], ['rear', -1]]) {
        W.vtol.shown = shown;
        assert.deepEqual(deflections(), { tilt_frontL: u, tilt_frontR: u }, shown);
    }
    Object.assign(W.vtol, { shown: null, unlocked: { id: 'tilt_frontR', field: 'vertical' } });
    assert.deepEqual(deflections(), { tilt_frontR: -0.8 }, 'the one with an open slider');
    // angles by hand: airplane, 45, vertical, the rear endpoint 11.25 behind vertical
    assert.deepEqual(['horizontal', 'middle', 'vertical', 'rear'].map((p) => angle(TILT_POSITIONS[p])), [90, 45, 0, -11.25]);

    const wizard = read('tabs/servoWizard.js');
    const modelState = cutLoose(wizard, 'function modelState() {', { W: { page: 'tilt', gen: { surfaces: [] }, assignment: [] }, surfaceLabels: () => ({}),
        tiltModelDeflections: () => ({ tilt_frontL: -0.8 }) });
    assert.deepEqual(modelState().deflections, { tilt_frontL: -0.8 });
});
