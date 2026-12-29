import test from 'node:test';
import assert from 'node:assert/strict';
import { generate, startBuild, isTiltLayout } from '../js/servoWizardGenerator.js';
import { generateBuild } from '../js/vtolBuild.js';
import { LAYOUTS, planVtol, vtolMotorPositions, wiredMotors } from '../js/vtolMixer.js';
import { isValidMotorPositions } from '../js/motorReorder.js';

const wing = generate({ tail: 'none' }).surfaces;
const plane = generate({ tail: 'conventional', differential: 'none' }).surfaces;
const vtail = generate({ tail: 'vtail', differential: 'none' }).surfaces;
const rows = (profile) => profile.motorRules.map((r) => [r.throttle, r.roll, r.pitch, r.yaw]);
const rulesOf = (profile, id) => profile.surfaces.find((s) => s.id === id).rules.map((r) => [r.input, r.weight]);
const codes = (plan) => plan.problems.map((p) => (p.axis ? `${p.code}:${p.axis}` : p.code));

test('Y3 gives the motor mixers and the tilt of docs/VTOL.md', () => {
    const { ok, profiles: [airplane, hover] } = planVtol({ layout: 'tiltY3', surfaces: plane });
    assert.ok(ok);
    assert.deepEqual(rows(airplane), [[1, 0, 0, 0], [1, 0, 0, 0], [-1, 0, 0, 0]]);
    assert.deepEqual(rows(hover), [[1, 1, -0.667, 0], [1, -1, -0.667, 0], [1, 0, 1.333, 0]]);
    assert.deepEqual(rulesOf(airplane, 'tilt_frontL'), [[29, 100]]);
    assert.deepEqual(rulesOf(hover, 'tilt_frontL'), [[29, -80], [38, 80], [2, -22]]);
    assert.deepEqual(rulesOf(hover, 'tilt_frontR'), [[29, -80], [38, 80], [2, 22]]);
});

test('four motors give the Quad X of js/model.js', () => {
    const { profiles: [, hover] } = planVtol({ layout: 'tiltQuad', surfaces: wing });
    assert.deepEqual(rows(hover), [[1, 1, -1, -1], [1, -1, -1, 1], [1, 1, 1, 1], [1, -1, 1, -1]]);
});

test('twin tail sitter gives the weights of the INAV guide, hover roll as derived from the firmware', () => {
    const { profiles: [airplane, hover] } = planVtol({ layout: 'tail2', surfaces: wing });
    assert.deepEqual(rows(airplane), [[1, 0, 0, 0.4], [1, 0, 0, -0.4]]);
    assert.deepEqual(rows(hover), [[1, 1, 0, 0], [1, -1, 0, 0]]);
    assert.deepEqual(rulesOf(airplane, 'elevon1L'), [[0, -35], [1, -35]]);
    assert.deepEqual(rulesOf(hover, 'elevon1L'), [[2, -100], [1, -100]]);
});

test('the factor of a segment keeps the axes apart', () => {
    const surfaces = generate({ tail: 'none', ailerons: 2, aileronFactors: [100, 50] }).surfaces;
    const weights = (dropped) => planVtol({ layout: 'tail4', surfaces, dropped }).profiles[0].surfaces.map((s) => s.rules.find((r) => r.input === 0).weight);
    assert.deepEqual(weights([]).map(Math.abs).sort((a, b) => a - b), [18, 18, 35, 35]);
    assert.ok(Math.abs(weights(['elevon1L']).reduce((sum, w) => sum + w, 0)) <= 1);
});

test('what a layout cannot do is refused', () => {
    const tilt = (motors, layout = 'tiltY3') => codes(planVtol({ layout, motors, surfaces: plane }));
    const none = { tilt: 'none' };
    assert.deepEqual(tilt({ frontL: { prop: 'pusher' } }), ['TILT_THRUST_BACKWARD']);
    assert.deepEqual(tilt({ frontL: { prop: 'pusher', tilt: 'backward' } }), []);
    assert.deepEqual(tilt({ frontL: none }), ['TILT_ONE_SIDED']);
    assert.deepEqual(tilt({ frontL: none, frontR: none, rear: { tilt: 'forward' } }), ['AXIS_UNCOVERED:yaw']);
    assert.deepEqual(tilt({ frontL: none, frontR: none }, 'tiltQuad'), ['NO_TILT_MOTOR']);
    assert.deepEqual(tilt({ frontL: { spin: 'ccw' } }, 'tiltQuad'), ['SPIN_NO_YAW']);
    assert.deepEqual(tilt({ frontL: { spin: 'ccw' }, rear: { spin: 'ccw' } }), ['SPIN_UNBALANCED']);
    assert.deepEqual(codes(planVtol({ layout: 'tiltY3' })), ['AXIS_UNCOVERED:roll', 'AXIS_UNCOVERED:pitch']);
    const drop = (layout, surfaces, ...dropped) => planVtol({ layout, surfaces, dropped });
    // left out only where enough motors remain: with two the surface stays
    assert.deepEqual(drop('tail2', wing, 'elevon1L').profiles, drop('tail2', wing).profiles);
    assert.ok(!drop('tail3Top', wing, 'elevon1L', 'elevon1R').ok); // three motors cannot roll the airplane
    assert.ok(drop('tail4', wing, 'elevon1L', 'elevon1R').ok);
    assert.deepEqual(codes(drop('tail3Top', plane, 'elevator')), ['AXIS_NEEDS_THROTTLE:pitch']);
    // a tail behind the propellers' wash does nothing in hover
    assert.deepEqual(codes(drop('tail2', plane)), ['AXIS_UNCOVERED:pitch']);
    assert.deepEqual(codes(drop('tail2', wing)), []);
    assert.deepEqual(codes(drop('tail4', wing, 'elevon1R')), ['ROLL_DISTURBS:pitch', 'AXIS_NEEDS_THROTTLE:pitch']);
    assert.deepEqual(codes(drop('tail4', vtail, 'vtailR')), ['SURFACE_UNUSED', 'AXIS_NEEDS_THROTTLE:pitch']);
    assert.ok(drop('tail2', generate({ tail: 'none', gear: true }).surfaces, 'gear').ok);
    const full = startBuild(null, 39);
    Object.assign(full, { ailerons: 2, flaps: 2, gear: true, spoilers: 'center', free: ['a'],
        butterfly: true, camberFlaps: true, fullSpanAilerons: true, snapFlaps: true });
    full.vtol.motors = { rearL: { prop: 'pusher', tilt: 'backward' }, rearR: { prop: 'pusher', tilt: 'backward' } };
    const g = generateBuild(full);
    assert.deepEqual([g.ok, g.problems.map((p) => [p.code, p.count])], [false, [['TOO_MANY_RULES', 42]]]); // 34 in the airplane, 42 in hover
});

/*
 * Independent check: the outputs of the firmware's mixers for a command on one axis, the
 * forces they make (body frame x nose, y left, z up) and their moments r x F. Only the
 * commanded axis may turn, and the right way.
 */
const AXES = ['roll', 'pitch', 'yaw'];
const cross = ([a, b, c], [d, e, f]) => [b * f - c * e, c * d - a * f, a * e - b * d];
const add = (a, b) => a.map((v, i) => v + b[i]);
// airplane axes seen by the sensors turned for hover (boardalignment.c: x' = -z, y' = y, z' = x)
const toFrame = ([x, y, z], turned) => (turned ? [-z, y, x] : [x, y, z]);

const motorOutput = (r, c) => c.pitch * r.pitch + c.roll * r.roll - c.yaw * r.yaw;
const servoOutput = (rules, c) => rules.reduce((sum, r) => sum + r.weight / 100 * ([c.roll, c.pitch, c.yaw][r.input] ?? 0), 0);

// Force of a surface at its positive deflection and where it acts
const PANEL = { topL: [1, 1], topR: [-1, 1], bottomL: [1, -1], bottomR: [-1, -1] };
function surfaceForce(s) {
    const side = s.side === 'L' ? 1 : -1;
    if (s.avatar.zone === 'xwing') {
        const [y, z] = PANEL[s.avatar.panel];
        return { at: [-1, y, z], force: [0, y * z, -1] };   // trailing edge up, square to the panel
    }
    if (s.role === 'rudder') return { at: [-1, 0, 0], force: [0, 1, 0] };   // trailing edge right
    if (s.role === 'vtail') return { at: [-1, 0, 0], force: [0, side, -1] };
    if (s.role === 'elevator') return { at: [-1, 0, 0], force: [0, 0, -1] };
    return { at: [s.role === 'aileron' ? 0 : -1, side, 0], force: [0, 0, -1] };
}

function moments(plan, index, command) {
    const profile = plan.profiles[index];
    const up = isTiltLayout(plan.layout) ? [0, 0, 1] : [1, 0, 0];
    let thrust = [0, 0, 0];
    let torque = [0, 0, 0];
    plan.motors.forEach((m, i) => {
        const out = motorOutput(profile.motorRules[i], command);
        thrust = add(thrust, cross([m.x ?? 0, m.y, m.z ?? 0], up.map((v) => v * out)));
        torque = add(torque, up.map((v) => v * out * (m.spin === 'cw' ? 1 : -1)));
    });
    let surface = [0, 0, 0];
    profile.surfaces.filter((s) => s.role !== 'motorTilt').forEach((s) => {
        const { at, force } = surfaceForce(s);
        const out = servoOutput(s.rules, command);
        surface = add(surface, cross(at, force.map((v) => v * out)));
    });
    let tilt = [0, 0, 0];
    profile.surfaces.filter((s) => s.role === 'motorTilt').forEach((s) => {
        const m = plan.motors.find((o) => o.id === s.motor);
        tilt = add(tilt, cross([m.x, m.y, 0], [servoOutput(s.rules, command), 0, 0]));
    });
    return Object.fromEntries(Object.entries({ thrust, torque, surface, tilt }).map(([k, v]) => [k, toFrame(v, profile.tailsitter)]));
}

function checkProfile(name, plan, index) {
    const hover = index === 1;
    AXES.forEach((axis, a) => {
        const m = moments(plan, index, { roll: 0, pitch: 0, yaw: 0, [axis]: 1 });
        // two and three motors always have some torque left over: the surfaces' or the tilt's job
        const groups = plan.motors.length === 4 ? ['thrust', 'torque', 'surface', 'tilt'] : ['thrust', 'surface', 'tilt'];
        assert.ok(groups.some((g) => m[g][a] > 1e-3), `${name}, ${hover ? 'hover' : 'airplane'}: nothing makes ${axis}`);
        groups.forEach((g) => {
            assert.ok(m[g][a] > -1e-2, `${name}, ${hover ? 'hover' : 'airplane'}: ${g} turns ${axis} the wrong way`);
            AXES.forEach((other, o) => {
                if (o === a || (g === 'surface' && plan.coupled)) return;
                assert.ok(Math.abs(m[g][o]) < 2e-2, `${name}, ${hover ? 'hover' : 'airplane'}: ${g} for ${axis} also turns ${other}`);
            });
        });
    });
}

test('tail sitters: every command turns the aircraft about that axis only, in both profiles', () => {
    const cases = [];
    const subsets = (ids) => ids.reduce((all, id) => [...all, ...all.map((s) => [...s, id])], [[]]);
    ['tail2', 'tail3Top', 'tail3Bottom', 'tail4', 'xwing'].forEach((layout) => {
        (layout === 'xwing' ? [['xwing', []]] : [['wing', wing], ['plane', plane], ['vtail', vtail]]).forEach(([kind, surfaces]) => {
            const ids = layout === 'xwing' ? ['topL', 'topR', 'bottomL', 'bottomR'].map((p) => `elevon_${p}`) : surfaces.map((s) => s.id);
            (layout === 'tail2' ? [[]] : subsets(ids)).forEach((dropped) => cases.push({ layout, surfaces, dropped, kind }));
        });
    });
    let flown = 0;
    cases.forEach((c) => {
        const plan = { layout: c.layout, ...planVtol(c) };
        if (!plan.ok) return;
        flown++;
        // an elevon without its partner rolls and pitches: the motors hold pitch
        const left = plan.profiles[0].surfaces.map((s) => s.id);
        plan.coupled = c.layout !== 'tail2' && c.dropped.length > 0 && left.length > 0;
        [0, 1].forEach((i) => checkProfile(`${c.layout} ${c.kind} without [${c.dropped}]`, plan, i));
    });
    assert.ok(flown > 20, `${flown} cases`);
});

test('tilt rotors: every hover command turns the aircraft about that axis only', () => {
    const back = { prop: 'pusher', tilt: 'backward' };
    const cases = [
        { layout: 'tiltY3' }, { layout: 'tiltY3', motors: { rear: back } }, { layout: 'tiltQuad' },
        { layout: 'tiltQuad', motors: { rearL: back, rearR: back } },
        { layout: 'tiltQuad', motors: { frontL: { tilt: 'none' }, frontR: { tilt: 'none' }, rearL: back, rearR: back } },
        { layout: 'tiltQuad', motors: { frontL: { spin: 'ccw' }, frontR: { spin: 'cw' }, rearL: { spin: 'cw' }, rearR: { spin: 'ccw' } } },
    ];
    cases.forEach((c) => {
        const plan = { layout: c.layout, ...planVtol({ ...c, surfaces: plane }) };
        assert.ok(plan.ok, JSON.stringify(plan.problems));
        checkProfile(JSON.stringify(c), plan, 1);
    });
});

test('both profiles have the same surfaces in the same order', () => {
    Object.keys(LAYOUTS).forEach((layout) => {
        const { profiles: [a, b] } = planVtol({ layout, surfaces: plane });
        assert.deepEqual(a.surfaces.map((s) => s.id), b.surfaces.map((s) => s.id));
    });
});

test('reorder dialog: every motor of every layout where it sits on the picture, far enough apart to click', () => {
    // by hand: tilt rotor from above with the nose up, tail sitter from behind with the top up
    assert.deepEqual(vtolMotorPositions('tiltY3'), [{ x: 40, y: 40 }, { x: 160, y: 40 }, { x: 100, y: 160 }]);
    assert.deepEqual(vtolMotorPositions('tail3Bottom'), [{ x: 40, y: 100 }, { x: 160, y: 100 }, { x: 100, y: 160 }]);
    assert.deepEqual(vtolMotorPositions('xwing'), [{ x: 40, y: 40 }, { x: 160, y: 40 }, { x: 40, y: 160 }, { x: 160, y: 160 }]);
    for (const id of Object.keys(LAYOUTS)) {
        const positions = vtolMotorPositions(id);
        assert.ok(isValidMotorPositions(positions), id);
        assert.equal(positions.length, LAYOUTS[id].motors.length, id);
        positions.forEach((a, i) => positions.slice(i + 1).forEach((b) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 45, id)));
    }
});

// The Outputs tab's reorder dialog finds the layout motor of each FC rule from the hover rules
test('wiredMotors: every layout tells its motors apart, also wired in another order and with other spins', () => {
    for (const [layout, { motors }] of Object.entries(LAYOUTS)) {
        const ids = motors.map((m) => m.id);
        const hover = (plan) => plan.profiles[1].motorRules;
        assert.deepEqual(wiredMotors(layout, hover(planVtol({ layout }))), ids.map((_, i) => i), layout);
        const order = [...ids].reverse();
        const flipped = Object.fromEntries(ids.map((id) => [id, { spin: motors.find((m) => m.id === id).spin === 'cw' ? 'ccw' : 'cw' }]));
        assert.deepEqual(wiredMotors(layout, hover(planVtol({ layout, order, motors: flipped }))), order.map((id) => ids.indexOf(id)), `${layout} reversed`);
        assert.equal(wiredMotors(layout, hover(planVtol({ layout })).map(() => ({ throttle: 1, roll: 0, pitch: 0 }))), null, `${layout} unknown`);
    }
});
