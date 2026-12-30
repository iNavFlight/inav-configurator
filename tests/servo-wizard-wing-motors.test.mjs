#!/usr/bin/env node
/**
 * Servo wizard: motor rules left over from a multirotor on an airplane. An airplane preset picked on
 * the Mixer tab and saved without "Load and apply" leaves the motor rules on the FC. Their yaw weights
 * alone look like twins; their roll and pitch weights would stay on the wing motors. The wizard takes
 * them out or writes fresh rules, and names those that go. Rules as in js/model.js (presets 3 and 1).
 * The page's own functions are cut out of tabs/servoWizard.js: the module needs the browser.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { read } from './helpers/cut.mjs';
import { answeredMotorRule } from './helpers/firmwareMotor.mjs';
import * as G from '../js/servoWizardGenerator.js';
import * as S from '../js/servoWizardSession.js';

const { planMotorRules, diffThrustFor, lostMotorRules } = G;
const rule = (throttle, roll, pitch, yaw) => ({ throttle, roll, pitch, yaw });
const TWIN = { tail: 'conventional', drive: 'twin' };
const FRESH = [rule(1, 0, 0, 0.3), rule(1, 0, 0, -0.3)];
const LEFTOVER = {
    'Quad X': [rule(1, -1, 1, -1), rule(1, -1, -1, 1), rule(1, 1, 1, 1), rule(1, 1, -1, -1)],
    Tricopter: [rule(1, 0, 1.333, 0), rule(1, -1, -0.667, 0), rule(1, 1, -0.667, 0)],
};

describe('motor rules with roll or pitch on an airplane', () => {
    for (const [name, rules] of Object.entries(LEFTOVER)) {
        test(`${name}: fresh rules, motor 1 on the left; the slider starts at the preset's value`, () => {
            assert.deepEqual(planMotorRules(TWIN, rules), { rules: FRESH, write: true, slots: rules.length });
            assert.deepEqual(planMotorRules(TWIN, rules, -1).rules, [FRESH[1], FRESH[0]]);
            assert.deepEqual(diffThrustFor(TWIN, rules), { percent: 30, locked: false });
            assert.deepEqual(planMotorRules({ ...TWIN, diffThrust: 45 }, rules).rules, [rule(1, 0, 0, 0.45), rule(1, 0, 0, -0.45)]);
            assert.deepEqual(lostMotorRules(TWIN, rules), rules.map((r, i) => ({ motor: i + 1, ...r })));
        });
    }

    test('two motors: only the roll and pitch weights go, their sides and throttle stay as they are', () => {
        for (const [rules, after, slider] of [
            [[rule(1, 0.2, 0, -0.3), rule(0.9, -0.2, 0, 0.3)], [rule(1, 0, 0, -0.3), rule(0.9, 0, 0, 0.3)], { percent: 30, locked: false }],
            [[rule(1, 0, 0.1, 0.3), rule(1, 0, 0.1, 0.3)], [rule(1, 0, 0, 0.3), rule(1, 0, 0, 0.3)], { percent: 0, locked: true }],
            [[rule(1, 1, 0, 0), rule(1, -1, 0, 0)], [rule(1, 0, 0, 0), rule(1, 0, 0, 0)], { percent: 0, locked: true }],
        ]) {
            for (const sign of [1, -1]) assert.deepEqual(planMotorRules(TWIN, rules, sign), { rules: after, write: true, slots: 2 });
            assert.deepEqual(diffThrustFor(TWIN, rules), slider);
            assert.deepEqual(lostMotorRules(TWIN, rules), rules.map((r, i) => ({ motor: i + 1, ...r })));
        }
        const one = [rule(1, 0, 0, 0.3), rule(1, 0.2, 0, -0.3)];
        assert.deepEqual(lostMotorRules(TWIN, one), [{ motor: 2, ...one[1] }], 'the other one does not change');
        assert.deepEqual(planMotorRules({ ...TWIN, diffThrust: 45 }, one).rules, [rule(1, 0, 0, 0.45), rule(1, 0, 0, -0.45)]);
    });

    test('one motor: a roll, pitch or yaw weight goes, its throttle weight stays', () => {
        for (const drive of ['nose', 'none']) for (const left of [rule(0.9, 0.5, 0, 0), rule(0.9, 0, -0.5, 0), rule(0.9, 0, 0, 0.3)]) {
            assert.deepEqual(planMotorRules({ drive }, [left]), { rules: [rule(0.9, 0, 0, 0)], write: true, slots: 1 });
            assert.deepEqual(lostMotorRules({ drive }, [left]), [{ motor: 1, ...left }]);
        }
    });

    test('a tuned throttle weight is no leftover: the rules stay, nothing is named', () => {
        for (const rules of [[rule(0.9, 0, 0, 0.3), rule(0.95, 0, 0, -0.3)], [rule(0.9, 0, 0, 0), rule(0.9, 0, 0, 0)]]) {
            assert.deepEqual(planMotorRules(TWIN, rules), { rules, write: false, slots: 0 });
            assert.deepEqual(lostMotorRules(TWIN, rules), []);
        }
        assert.deepEqual(planMotorRules({ drive: 'nose' }, [rule(0.9, 0, 0, 0)]), { rules: [rule(0.9, 0, 0, 0)], write: false, slots: 0 });
    });

    test('another number of motors: rules set by hand are named, plain ones are not', () => {
        assert.deepEqual(lostMotorRules({ drive: 'nose' }, FRESH).map((r) => r.motor), [1, 2]);
        assert.deepEqual(lostMotorRules(TWIN, [rule(1, 0, 0, 0)]), []);
        assert.deepEqual(lostMotorRules(TWIN, [rule(0.8, 0, 0, 0)]).map((r) => r.motor), [1]);
        assert.deepEqual(lostMotorRules(TWIN, []), []);
        assert.deepEqual(lostMotorRules({ drive: 'nose' }, [rule(1, 0, 0, 0), rule(1, 0, 0, 0)]), []);
        // one of them is enough: the list is the whole mixer, not a part of it
        const rules = [rule(1, 0, 0, 0), rule(1, 0, 0, 0), rule(1, 0.2, 0, 0)];
        assert.deepEqual(lostMotorRules(TWIN, rules).map((r) => r.motor), [1, 2, 3]);
    });

    test('no drive in the build: the motors stay; all weights of a multirotor go, yaw too, and are named; yaw alone may be a twin and stays', () => {
        const quad = LEFTOVER['Quad X'];
        assert.deepEqual(planMotorRules({ drive: 'none' }, quad), { rules: Array(4).fill(rule(1, 0, 0, 0)), write: true, slots: 4 });
        // one roll weight is enough, a tuned throttle stays
        assert.deepEqual(planMotorRules({ drive: 'none' }, [rule(0.9, 0.2, 0, 0.3), rule(1, 0, 0, -0.3)]).rules, [rule(0.9, 0, 0, 0), rule(1, 0, 0, 0)]);
        assert.deepEqual(planMotorRules({ drive: 'none' }, quad, 1, quad, false), { rules: quad, write: false, slots: 0 });
        assert.deepEqual(lostMotorRules({ drive: 'none' }, quad).map((r) => r.motor), [1, 2, 3, 4]);
        assert.deepEqual(planMotorRules({ drive: 'none' }, FRESH), { rules: FRESH, write: false, slots: 0 });
        assert.deepEqual(lostMotorRules({ drive: 'none' }, FRESH), []);
    });

    test('a mixer profile that is not an airplane\'s: roll and pitch weights are not judged', () => {
        const quad = LEFTOVER['Quad X'];
        assert.deepEqual(planMotorRules(TWIN, quad, 1, quad, false), { rules: quad, write: false, slots: 0 });
        assert.deepEqual(diffThrustFor(TWIN, quad, false), { percent: 100, locked: false });
        assert.deepEqual(lostMotorRules(TWIN, quad, false), []);
    });

    test('after the reboot with the provisional mixer: the backup still says what went, the fresh rules stay', () => {
        const quad = LEFTOVER['Quad X'];
        assert.deepEqual(planMotorRules(TWIN, FRESH, 1, quad), { rules: FRESH, write: false, slots: 0 });
        assert.deepEqual(diffThrustFor(TWIN, quad), { percent: 30, locked: false });
        assert.equal(lostMotorRules(TWIN, quad).length, 4);
    });
});

const tab = read('tabs/servoWizard.js');
const part = (start, end) => { const i = tab.indexOf(start); assert.ok(i >= 0, start); return tab.slice(i, tab.indexOf(end, i) + end.length); };
const copy = (x) => JSON.parse(JSON.stringify(x));
const HOLD = rule(-1, 0, 0, 0); // placeholder
const AIRPLANE = 1; // js/model.js PLATFORM
const MULTIROTOR = 0;

// The page on an FC with these motor rules in its active and its other mixer profile
function wizard(motorRules, { build = TWIN, platformType = AIRPLANE, other = [], backup = null, yawMotorDirection = 0 } = {}) {
    const gen = G.generate(build);
    const servos = Array.from({ length: gen.servoCount }, (_, i) => ({ target: i + 1, input: 0, rate: 100, speed: 0, condition: -1 }));
    const fc = { motors: copy(motorRules), servoRules: servos, log: [] };
    const W = { build: gen.build, gen, page: 'build', backup, otherRules: [], get ownMotorRules() { return fc.motors.map(answeredMotorRule); }, otherMotorRules: other, motorSlots: 0, lostRules: [], lc: null, safety: {},
        mixer: { servos: [], rules: [], compensation: { kept: [], dropped: [], lost: [] } } };
    const noop = async () => {};
    const env = { ...G, ...S, W, PLATFORM: { AIRPLANE }, WIZARD_HAS_FLAPS: false, fcIo: { isArmed: async () => false }, outputOff: () => false, manualMode: { sync: noop }, beginSession: async () => { fc.log.push('session'); },
        FC: { MOTOR_RULES: { getMotorCount: () => 12 }, MIXER_CONFIG: { platformType, hasFlaps: false, yawMotorDirection }, getServoMixInputName: String },
        t: (k, a = []) => `[${[k, ...a].join('|')}]`, noteP: (x) => `<note>${x}</note>`, warningP: (x) => `<warn>${x}</warn>`,
        selectRow: () => '', options: () => '', DRIVE_NAMES: {}, button: () => '', abortButton: () => '', cliBlock: () => '', mixerSetLines: () => [],
        inputRow: (input) => input, smixLines: () => [], motorPlanLines: () => [], provisionalFrees: () => null, propRow: () => '', FIRST_SERVO: 1,
        servoOutputs: () => ({ positions: [] }), DRIVE_OFFSETS_US: [], toggleRow: () => '', endStopFunctions: () => false, safetyComplete: () => true, servoLines: () => [], drivingServos: () => [], buildIndexes: () => [],
        readMotorRulesPlain: () => fc.motors.filter((r) => r.throttle).map(answeredMotorRule), readServoRulesPlain: () => copy(fc.servoRules), preflightProblems: () => [], problemText: (p) => p.code, requireMotorRules: () => {}, requireRunProfile: noop, readBeforeRun: noop, requirePlanned: noop, errorText: String, tuningKind: () => null,
        currentFcPlain: () => ({ mixer: {}, servoRules: fc.servoRules, servoConfig: [], motorRules: fc.motors }),
        saveBuild: () => {}, saveRun: (phase) => { fc.log.push(`run ${phase} ${W.motorSlots}`); }, provisionalReady: () => true, bootedWithMore: () => false, toReboot: () => { W.page = 'reboot'; }, setMixerConfigForBuild: () => {},
        putServoRules: () => {}, saveMixerConfig: noop, sendServoRules: noop, readUptime: async () => 1, restoreBackupToFc: noop,
        writeMotorRules: async (rules) => { rules.forEach(({ index, ...r }) => { fc.motors[index] = r; }); fc.log.push(`motors ${rules.length}`); },
        saveToEeprom: async () => { fc.log.push('saved'); }, rebootFc: () => { fc.log.push('reboot'); },
        // an airplane: the parts of the VTOL wizard and of the motor step stay out
        compensationNotes: () => '', outputWanted: () => false, isVtol: () => false, tiltSafetyRow: () => '', rebootFrees: () => null, rebootAsks: () => false, freedText: () => '',
        withFcWiring: (b) => b, fcWiring: () => null, generateForFc: () => W.gen };
    const source = [...['function motorSign() {', 'function motorPlanFor(', 'function motorPlanWrites(', 'function diffThrustRow(', 'function lostMotorsNote(', 'function twinWarning(', 'function driveRows(',
        'function contentApply() {', 'function contentReboot(', 'function rebootHtml(', 'function startBuildRun(', 'async function markBoot(', 'function contentSafety('].map((s) => part(s, '\n}')), ...['const motorRulesBefore = ', 'const onAirplane = ', 'const otherMotors = ', 'const motorBuild = ', 'const sharedMotors = ', 'const motorCount = ', 'const fewerMotorRules = ', 'const freshTwins = '].map((s) => part(s, ';\n')),
    `const ACTIONS = { ${["'build-next': async () => {", "'write-provisional': async () => {", 'start: async () => {'].map((s) => part(s, '\n    },')).join('\n')} };`].join('\n');
    const page = new Function(...Object.keys(env), `${source}; return { ACTIONS, driveRows, motorPlanFor, contentApply, contentReboot, contentSafety };`)(...Object.values(env));
    return { W, fc, page, drive: () => page.driveRows(W.build, page.motorPlanFor(W.build)) };
}

const QUAD_LIST = [[-1, 1, -1], [-1, -1, 1], [1, 1, 1], [1, -1, -1]]
    .map(([r, p, y], i) => `M${i + 1}: [controlAxisThrottle] 1, [controlAxisRoll] ${r}, [controlAxisPitch] ${p}, [controlAxisYaw] ${y}`).join('; ');

describe('the page', () => {
    test('build and Apply page name every rule that goes, where motor 1 is and how to check it', () => {
        const s = wizard(LEFTOVER['Quad X']);
        const build = s.drive();
        assert.ok(build.includes('<warn>[servoWizardMotorRulesChange|4|2]</warn>'));
        for (const html of [build, s.page.contentApply()]) {
            assert.ok(html.includes(`<warn>[servoWizardMotorRulesLost|${QUAD_LIST}]</warn>`), html);
            assert.ok(html.includes('<note>[servoWizardTwinNote]</note>'));
            assert.equal(html.split('<warn>[servoWizardControlTwin|1]</warn>').length, 2);
        }
    });

    test('rules that stay: no word of it; one motor instead: named, without the twins\' notes', () => {
        const stay = wizard(FRESH);
        for (const html of [stay.drive(), stay.page.contentApply()]) assert.doesNotMatch(html, /MotorRulesLost|TwinNote|SidesKept|MotorRulesRewrite/);
        const nose = wizard(LEFTOVER['Quad X'], { build: { tail: 'conventional', drive: 'nose' } }).drive();
        assert.match(nose, /MotorRulesLost/);
        assert.doesNotMatch(nose, /TwinNote|ControlTwin/);
    });

    test('two motors that lose a roll weight: named, but no word that motor 1 is the left one', () => {
        const rules = [rule(1, 0.2, 0, -0.3), rule(1, -0.2, 0, 0.3)];
        const html = wizard(rules).drive();
        assert.match(html, /MotorRulesLost.*<note>\[servoWizardMotorSidesKept\]<\/note>/);
        assert.doesNotMatch(html, /TwinNote|ControlTwin|MotorRulesRewrite/);
        // another differential thrust rewrites yaw
        for (const now of [rules, FRESH]) assert.match(wizard(now, { build: { ...TWIN, diffThrust: 45 } }).drive(), /MotorRulesRewrite/);
    });

    test('new wing motors after one plain motor or none: motor 1 on the left and the bench check, though no rule is named', () => {
        for (const now of [[], [rule(1, 0, 0, 0)]]) {
            const s = wizard(now);
            for (const html of [s.drive(), s.page.contentApply()]) {
                assert.match(html, /<note>\[servoWizardTwinNote\]<\/note>/);
                assert.match(html, /<warn>\[servoWizardControlTwin\|1\]<\/warn>/);
                assert.doesNotMatch(html, /MotorRulesLost/);
            }
        }
    });

    test('a resumed run names the rules before it writes them: on the reboot page, or on the safety page if the count stays', () => {
        const quad = LEFTOVER['Quad X'];
        const list = `<warn>[servoWizardMotorRulesLost|${QUAD_LIST}]</warn>`;
        const page = (rules, resumed, name, backup = rules) => {
            const s = wizard(rules, { backup: { motorRules: backup } });
            s.W.resumed = resumed;
            return s.page[name]();
        };
        assert.ok(page(quad, true, 'contentReboot').includes(list));
        const roll = [rule(1, 0.2, 0, -0.3), rule(1, -0.2, 0, 0.3)];
        assert.match(page(roll, true, 'contentSafety'), /MotorRulesLost/);
        // named on the build page of the same run, or written already
        for (const html of [page(quad, false, 'contentReboot'), page(roll, false, 'contentSafety'), page(FRESH, true, 'contentSafety', quad)]) assert.doesNotMatch(html, /MotorRulesLost/);
    });

    test('the plan goes by the backup: slider at 0 % written, then 30 %: the old sides are back', () => {
        const zero = [rule(1, 0, 0, 0), rule(1, 0, 0, 0)];
        const s = wizard(zero, { build: { ...TWIN, diffThrust: 30 }, backup: { motorRules: [FRESH[1], FRESH[0]] } });
        assert.deepEqual(s.page.motorPlanFor(s.W.build).rules, [FRESH[1], FRESH[0]]);
    });

    test('the backup holds the four rules as they are, "Abort and restore" writes them and empties the rest', () => {
        const quad = LEFTOVER['Quad X'];
        const get = (r) => ({ getThrottle: () => r.throttle, getRoll: () => r.roll, getPitch: () => r.pitch, getYaw: () => r.yaw });
        const FC = { MIXER_CONFIG: {}, SERVO_CONFIG: [], MOTOR_RULES: { get: () => quad.map(get) } };
        const env = { ...G, FC, requireLogicConditions: () => {}, readServoRulesPlain: () => [], readLogicConditionsPlain: () => [] };
        const { motorRules } = new Function(...Object.keys(env), `${part('const plainMotorRule = ', ';\n')}${part('function readMotorRulesPlain(', '\n}')}\n${part('function currentFcPlain(', '\n}')}\nreturn currentFcPlain();`)(...Object.values(env));
        assert.deepEqual(motorRules, quad);
        assert.deepEqual(S.motorRestoreWrites(motorRules, 12), Array.from({ length: 12 }, (_, index) => ({ index, ...(quad[index] || rule(0, 0, 0, 0)) })));
    });

    test('the bench check names the left motor by the rules after the run; no claim if they do not tell the sides', () => {
        const left = (rules, more) => wizard(rules, more).page.contentApply().match(/servoWizardControlTwin(?:\||(?=OneWay))([^\]]*)/)?.[1];
        const [plus, minus, none] = [rule(1, 0, 0, 0.3), rule(1, 0, 0, -0.3), rule(1, 0, 0, 0)];
        assert.equal(left([]), '1', 'new rules');
        assert.equal(left([none]), '1', 'one motor before');
        assert.equal(left([plus, minus]), '1');
        assert.equal(left([minus, plus]), '2', 'the sides of the rules that stay');
        // motor_direction_inverted turns the yaw mix round
        assert.equal(left([], { yawMotorDirection: 1 }), '1');
        assert.equal(left([plus, minus], { yawMotorDirection: 1 }), '2');
        assert.equal(left([plus, rule(1, 0, 0, 0.15), rule(1, 0, 0, -0.15), minus]), '1, 2');
        assert.equal(left([none, none]), undefined, 'nothing to check');
        for (const rules of [[none, plus], [plus, none], [plus, plus], [minus, minus]]) assert.equal(left(rules), 'OneWay');
        assert.equal(left([minus, plus], { build: { ...TWIN, diffThrust: 0 } }), undefined, 'switched off');
    });

    test('no drive: a note that the throttle keeps driving the motors there are, with yaw left the rudder too; without any no word', () => {
        const none = { build: { tail: 'conventional', drive: 'none' } };
        const note = '<note>[servoWizardMotorRulesLeft]</note>';
        for (const rules of [LEFTOVER['Quad X'], [rule(1, 0, 0, 0)], [rule(1, 0, 0, 0.3)]]) assert.ok(wizard(rules, none).drive().includes(note));
        assert.ok(wizard(FRESH, none).drive().includes('<note>[servoWizardMotorRulesLeftYaw]</note>'));
        assert.match(wizard(LEFTOVER['Quad X'], none).drive(), /MotorRulesLost.*MotorRulesLeft\]/, 'first what goes');
        assert.doesNotMatch(wizard(LEFTOVER['Quad X'], none).drive(), /MotorRulesRewrite/, 'nothing about differential thrust');
        assert.ok(!wizard([rule(-1, 0, 0, 0)], none).drive().includes(note), 'a placeholder does not run');
        for (const s of [wizard([], none), wizard(LEFTOVER['Quad X'])]) assert.ok(!s.drive().includes(note));
    });

    test('the slider: locked and really disabled without known sides, free with fresh rules', () => {
        const slider = (rules) => wizard(rules).drive().match(/<input type="range"[^>]*>/)[0];
        for (const rules of [[rule(1, 0, 0, 0), rule(1, 0, 0, 0)], [rule(1, 0, 0, 0), rule(1, 0, 0, 0.3)]]) {
            assert.match(slider(rules), / value="0" .* disabled>/);
            assert.ok(wizard(rules).drive().includes('<note>[servoWizardDiffThrustLocked]</note>'));
        }
        for (const rules of [LEFTOVER['Quad X'], FRESH]) {
            assert.match(slider(rules), / value="30" /);
            assert.doesNotMatch(slider(rules), /disabled/);
        }
    });

    test('motors in the other mixer profile too: the slider is locked with its reason, a value set before does not count', () => {
        const other = LEFTOVER['Quad X'];
        for (const [rules, percent] of [[FRESH, 30], [[HOLD, HOLD, ...FRESH], 30], [[rule(1, 0, 0, 0), rule(1, 0, 0, 0)], 0]]) {
            const s = wizard(rules, { other, build: { ...TWIN, diffThrust: 45 } });
            assert.match(s.drive(), new RegExp(` value="${percent}" .* disabled>.*<note>\\[servoWizardDiffThrustOtherProfile\\]</note>`, 's'));
            assert.doesNotMatch(s.drive(), /DiffThrustLocked/);
            assert.deepEqual(s.page.motorPlanFor(s.W.build), { rules, write: false, slots: 0, outputs: 4 });
        }
    });

    test('a motor that runs in the other mixer profile too: named, whatever the drive; placeholders do not run', () => {
        const shared = (rules, other, drive) => wizard(rules, { other, build: { ...TWIN, drive } }).drive().match(/<note>\[servoWizardMotorShared\|([^\]]*)\]<\/note>/)?.[1];
        const other = LEFTOVER['Quad X'];
        const one = rule(1, 0, 0, 0);
        assert.equal(shared([one], other, 'nose'), '1');
        assert.equal(shared(FRESH, other, 'twin'), '1, 2');
        assert.equal(shared([HOLD, one], other, 'none'), '2');
        for (const [rules, there] of [[[HOLD, HOLD, HOLD, HOLD, one], other], [[one], []], [[one, HOLD], [HOLD, one]]]) assert.equal(shared(rules, there, 'nose'), undefined);
    });

    test('yaw weights of placeholders are no differential thrust: not read, not scaled', () => {
        const held = [rule(-1, 0, 0, 1), rule(-1, 0, 0, -1)];
        const rules = [...held, ...FRESH];
        assert.deepEqual(G.diffThrustFor(TWIN, rules), { percent: 30, locked: false });
        assert.deepEqual(planMotorRules({ ...TWIN, diffThrust: 60 }, rules).rules, [...held, rule(1, 0, 0, 0.6), rule(1, 0, 0, -0.6)]);
        const plain = [...held, rule(1, 0, 0, 0), rule(1, 0, 0, 0)];
        assert.deepEqual(G.diffThrustFor(TWIN, plain), { percent: 0, locked: true });
        assert.deepEqual(planMotorRules({ ...TWIN, diffThrust: 60 }, plain).rules, plain);
        // a placeholder is no other side
        for (const way of [1, -1]) assert.equal(G.diffThrustFor(TWIN, [rule(-1, 0, 0, -way), rule(1, 0, 0, 0.3 * way), rule(1, 0, 0, 0.3 * way)]).locked, true);
    });

    test('four motors before, two after: the servo outputs move, so provisional mixer and reboot come first', async () => {
        const s = wizard(LEFTOVER['Quad X']);
        await s.page.ACTIONS['build-next']();
        assert.equal(s.W.page, 'reboot');
        assert.equal(s.W.motorPlan.outputs, 2);
        assert.deepEqual(s.fc.log, [], 'nothing written yet');
        await s.page.ACTIONS['write-provisional']();
        assert.deepEqual(s.fc.motors, [...FRESH, ...Array(10).fill(rule(0, 0, 0, 0))]);
        // the slots (all of the FC's 12) are in the run record before they are written, the reboot follows the save
        assert.deepEqual(s.fc.log, ['run safety 12', 'motors 12', 'saved', 'run safety 12', 'reboot']);
        // the same servo rules and motors that stay: straight to the safety page
        const same = wizard(FRESH);
        await same.page.ACTIONS['build-next']();
        assert.equal(same.W.page, 'safety');
    });

    test('a run continued after an update, with the four motors still on the FC: no identification before the reboot', async () => {
        const s = wizard(LEFTOVER['Quad X'], { backup: { motorRules: LEFTOVER['Quad X'] } });
        s.W.page = 'safety';
        await s.page.ACTIONS.start();
        assert.equal(s.W.page, 'reboot');
        assert.deepEqual(s.fc.log, []);
    });

    test('the run resumed after that reboot: rules as written, the page still names the old ones', () => {
        const s = wizard(FRESH, { backup: { motorRules: LEFTOVER['Quad X'] } });
        assert.equal(s.page.motorPlanFor(s.W.build).write, false);
        assert.ok(s.page.contentApply().includes(QUAD_LIST));
        assert.match(s.page.contentApply(), /TwinNote/, 'new rules by the backup, not by those on the FC now');
    });

    test('another mixer profile, or a platform that is no airplane: its multirotor rules are not touched', async () => {
        const quad = LEFTOVER['Quad X'];
        const s = wizard(FRESH, { other: quad });
        assert.deepEqual(s.page.motorPlanFor(s.W.build), { rules: FRESH, write: false, slots: 0, outputs: 4 });
        assert.doesNotMatch(s.drive(), /MotorRulesLost/);
        // left over in the active profile, and four motors in the other one: the motor outputs stay four
        // (the build page refuses that: OTHER_PROFILE_MOTORS)
        const both = wizard(quad, { other: quad });
        assert.deepEqual(both.page.motorPlanFor(both.W.build), { rules: FRESH, write: true, slots: 12, outputs: 4 });
        assert.deepEqual(both.W.otherMotorRules, quad);
        const multirotor = wizard(quad, { platformType: MULTIROTOR });
        assert.equal(multirotor.page.motorPlanFor(multirotor.W.build).write, false);
        assert.doesNotMatch(multirotor.drive(), /MotorRulesLost/);
    });
});
