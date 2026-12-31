#!/usr/bin/env node
/**
 * Servo wizard: what is left on the FC and in the store after "identify again", a skipped
 * element, a skipped element taken back, and a Throws Wizard save before the next run.
 * The page's own functions (tabs/servoWizard.js, cut out of the source: the module needs the
 * browser) run against a simulated FC. Expected values by hand, servos 1000..2000 around 1500
 * unless noted.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as G from '../js/servoWizardGenerator.js';
import * as S from '../js/servoWizardSession.js';
import { positionRules, loadedPositions, changedRules, positionMemory } from '../js/servoDeflections.js';

const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');

function cut(start, end) {
    const from = tab.indexOf(start);
    assert.ok(from >= 0, start);
    return tab.slice(from, tab.indexOf(end, from) + end.length);
}
const SOURCE = [
    ...['function lastLogic() {', 'function planLogic(', 'function planFinal() {', 'function requireLogicConditions() {', 'function takeFinal() {', 'function skipServoPages() {', 'function refusePlanErrors() {', 'async function identifyAgain() {', 'function startBuildRun() {', 'async function endSession() {', 'function runApplied(', 'async function writeLogicConditionSlots(', 'async function writeFinalToRam() {',
        'async function writeRunServoConfigs() {', 'async function unskip(', 'async function nextPosition() {',
        'async function open(', 'function rememberThrows(', 'async function restoreDeflectionBackup(', 'const ACTIONS = {'].map((s) => cut(s, '\n}')),
    ...['const runGen = ', 'const runChecks = ', 'const runServoConfigs = ', 'const buildIndexes = '].map((s) => cut(s, ';\n')),
    `async function ${cut('writeDeflections(servos, backup, rules = [], positions = {}, beforeSave = () => {}) {', '\n    }')}`,
].join('\n');

const lcOf = (patch = {}) => ({ ...G.EMPTY_LOGIC_CONDITION, ...patch });
const servoOf = (patch = {}) => ({ min: 1000, max: 2000, middle: 1500, rate: 100, ...patch });
const ans = (surface, measured = 1) => ({ surface, seen: measured, measured });

/* A run on a simulated FC. servos / lcs: patches by index of the FC before the run. */
function wizard(build, { servos = {}, lcs = {}, rules = [], result = null, key = 'FC-1' } = {}) {
    const fc = {
        servo: Array.from({ length: 18 }, (_, i) => servoOf(servos[i])),
        lc: Array.from({ length: 64 }, (_, i) => lcOf(lcs[i])),
        rules: JSON.parse(JSON.stringify(rules)), calls: [], log: [],
    };
    const copy = (x) => JSON.parse(JSON.stringify(x));
    const gen = G.generate(build);
    let lcAsLoaded = copy(fc.lc);
    const W = { build: gen.build, gen, skipped: [], assignment: [], checks: {}, pos: 0, page: 'review', lcTouched: [], lcWrites: [], motorSlots: 0,
        vtol: {}, backup: { servoConfig: copy(fc.servo), logicConditions: copy(fc.lc), servoRules: copy(fc.rules) }, session: { restore: async () => true, center: async () => {} } };
    const db = { entry: { build: gen.build, result } };
    const noop = async () => {};
    const call = (name) => async () => { fc.calls.push(name); };
    // the motor step (tabs/servoWizardMotors.js) is not part of these runs
    const env = { ...G, ...S, W, isVtol: () => false, hasMotorStep: () => false, FIRST_SERVO: 1, FC: { SERVO_CONFIG: copy(fc.servo), MIXER_CONFIG: {}, SERVO_RULES: { getServoRulesCount: () => 36 } }, MSPCodes: {},
        mspHelper: { logicConditionsComplete: () => true }, GUI: { log: (m) => fc.log.push(m) }, t: (k) => k, plain: (k) => k, errorText: String, logError: (e) => { throw e; },
        savedEntry: () => db.entry, saveBuild: (b, r) => { db.entry = copy({ build: b, result: r || db.entry.result }); },
        // the page's copy of the logic conditions: as loaded before the run, until reload()
        readLogicConditionsPlain: () => copy(lcAsLoaded),
        logicConditionPayload: (c) => c,
        mspCall: async (_, { index, role, ...c }) => { fc.lc[index] = { ...c }; },
        fcIo: { writeServoConfig: async (i, c) => { fc.servo[i] = { ...c }; }, readServoConfig: async () => copy(fc.servo),
            readServoRules: async () => copy(fc.rules), isArmed: async () => !!fc.armed, mixerProfile: async () => 0 },
        // both mixer profiles around the Throws Wizard's save: servo-wizard-profile-switch.test.mjs
        holdSaves: noop, releaseSaves: noop, throwsBefore: null, readBeforeThrows: async () => ({ profile: 0, own: { servoRules: copy(fc.rules) } }), readBesidePage: async () => ({}), profileChanges: () => [], mixedByThrows: async () => null,
        // skewRule: the next n rule writes land with another rate (read back must catch it)
        writeServoRule: async (slot, { target, input, rate, speed, condition }) => {
            fc.rules[slot] = { target, input, rate: fc.skewRule-- > 0 ? rate + 1 : rate, speed, condition };
        },
        requireRunProfile: noop, requirePlanned: noop, tuningKind: () => null, putServoRules: (r) => { fc.rules = r; }, motorPlanFor: () => ({ write: false }), ControlPose: function Pose() {},
        servoOutputs: (n) => ({ positions: Array.from({ length: n }, (_, p) => ({ label: `S${p + 1}` })) }),
        saveToEeprom: async () => {
            if (fc.refuses) throw new Error('refused');
            fc.eeprom = copy({ servo: fc.servo, lc: fc.lc });
        },
        fcKey: () => key, showView: call('showView'), guarded: call('guarded'), ensureSession: async () => {
            if (fc.armed) throw new Error('servoWizardArmed');
            fc.calls.push('session');
        },
        gotoPosition: async (p) => { W.pos = p; }, fixedWingKind: () => null, problemText: (p) => p.code,
        render: () => {}, manualMode: { offTicks: 0 },
    };
    for (const name of ['setMixerConfigForBuild', 'saveMixerConfig', 'writeMotorRules', 'sendServoRules', 'stopWatchdog', 'startWatchdog', 'saveRun', 'showCheck',
        'releasePose', 'freeServosDisarmed', 'clearRun', 'applyTuning', 'rebootFc', 'requireLogicConditions']) env[name] = noop;
    const page = new Function(...Object.keys(env), `${SOURCE}\nreturn { ACTIONS, unskip, nextPosition, open, writeDeflections };`)(...Object.values(env));
    const pass = async (assignment, skipped = []) => {
        W.assignment = assignment;
        W.skipped = skipped;
        await page.ACTIONS['to-control']();
    };
    const reload = () => { lcAsLoaded = copy(fc.lc); };
    return { W, fc, db, page, pass, reload, apply: () => page.ACTIONS.apply() };
}

const four = [ans('aileron1L'), ans('aileron1R'), ans('elevator'), ans('rudder')];

describe('identify again: nothing of the pass before stays on the FC', () => {
    test('mast skipped in the second pass: the motor lock of the first pass is gone, other conditions stay', async () => {
        const user = { enabled: 1, operation: 2, operandAType: 1, operandAValue: 12, operandBValue: 1500 };
        const w = wizard({ ailerons: 1, drive: 'mast' }, { lcs: { 1: user } });
        await w.pass([...four, ans('mast')]);
        // slots 0, 2, 3, 4 (1 is taken): the lock ends in OVERRIDE_THROTTLE (29)
        assert.deepEqual(w.W.lcTouched, [0, 2, 3, 4]);
        assert.equal(w.fc.lc[4].operation, 29);
        await w.pass([...four, null], ['mast']);
        await w.apply();
        assert.deepEqual(w.fc.eeprom.lc, Array.from({ length: 64 }, (_, i) => lcOf(i === 1 ? user : {})));
        assert.deepEqual(w.db.entry.result.lc, []);
    });

    test('the same pass twice: the same slots, each written once, also after the page read them anew (failed restore)', async () => {
        const w = wizard({ ailerons: 1, drive: 'mast' });
        await w.pass([...four, ans('mast')]);
        w.reload();
        await w.pass([...four, ans('mast')]);
        assert.deepEqual(w.W.lcWrites.map((c) => c.index), [0, 1, 2, 3]);
        assert.deepEqual(w.fc.lc.map((c, i) => (c.enabled ? i : -1)).filter((i) => i >= 0), [0, 1, 2, 3]);
    });

    test('the motor lock of an earlier run, skipped, then taken back: the lock is on the FC again', async () => {
        const first = wizard({ ailerons: 1, drive: 'mast' });
        await first.pass([...four, ans('mast')]);
        await first.apply();
        const lock = first.fc.eeprom.lc.slice(0, 4);
        const w = wizard({ ailerons: 1, drive: 'mast' }, { lcs: lock, result: first.db.entry.result });
        await w.pass([...four, null], ['mast']);
        assert.deepEqual(w.fc.lc.slice(0, 4), [lcOf(), lcOf(), lcOf(), lcOf()]);
        await w.pass([...four, ans('mast')]);
        assert.deepEqual(w.fc.lc.slice(0, 4), lock);
    });

    test('camber conditions set on the Modes tab survive flaps skipped in the first pass only', async () => {
        const build = { ailerons: 1, flaps: 1, butterfly: false };
        const full = [ans('flap1L'), ans('aileron1L'), ans('flap1R'), ans('aileron1R'), ans('elevator'), ans('rudder')];
        const first = wizard(build);
        await first.pass(full);
        await first.apply();
        const lcs = first.fc.eeprom.lc.slice(0, 3);
        lcs[0].operandBValue = 1800; // speed threshold, Modes tab
        const w = wizard(build, { lcs, result: first.db.entry.result });
        await w.pass([null, ans('aileron1L'), null, ans('aileron1R'), ans('elevator'), ans('rudder')], ['flap1L', 'flap1R']);
        assert.equal(w.fc.lc[0].enabled, 0);
        await w.pass(full);
        assert.deepEqual(w.fc.lc.slice(0, 3), lcs);
    });

    test('a servo empty in the second pass has its config from before the run, in RAM and in the EEPROM', async () => {
        const before = servoOf({ min: 1100, max: 1950, middle: 1520, rate: 70 });
        const w = wizard({ ailerons: 1, gear: true }, { servos: { 5: before } });
        // pass 1: the right aileron on servo 5, reversed: symmetric with the smaller side, 420 us
        await w.pass([ans('aileron1L'), ans('gear'), ans('elevator'), ans('rudder'), ans('aileron1R', -1)]);
        assert.deepEqual(w.fc.servo[5], { min: 1100, max: 1940, middle: 1520, rate: -100 });
        await w.pass([...four, null], ['gear']);
        assert.deepEqual(w.fc.servo[5], before);
        // whatever is in RAM by then
        w.fc.servo[5] = servoOf({ rate: 0 });
        await w.apply();
        assert.deepEqual(w.fc.eeprom.servo[5], before);
    });
});

describe('identify again: refused, or nothing identified', () => {
    test('armed: the page and what was identified stay', async () => {
        const w = wizard({ ailerons: 1 });
        await w.pass(four);
        w.W.checks = { rollRight: true };
        w.fc.armed = true;
        const { pose } = w.W;
        assert.ok(pose);
        await assert.rejects(w.page.ACTIONS.redo(), /servoWizardArmed/);
        assert.equal(w.W.pose, pose, 'the checks can still be shown');
        assert.deepEqual([w.W.page, w.W.assignment, w.W.checks], ['control', four, { rollRight: true }]);
    });

    test('a surface without a servo: no mixer is written', async () => {
        const w = wizard({ ailerons: 1 }, { rules: [{ target: 1, input: 0, rate: 100, speed: 0, condition: -1 }] });
        const before = structuredClone(w.fc.rules);
        await assert.rejects(w.pass([]), /SURFACE_MISSING/);
        assert.deepEqual([w.fc.rules, w.W.page], [before, 'review']);
    });
});

describe('skipped element taken back', () => {
    test('two skipped, one taken back: every servo where nothing moved is asked again, the others are not', async () => {
        const w = wizard({ ailerons: 1, gear: true, spoilers: 'center' });
        // build order: ailerons, spoiler, elevator, rudder, gear; servos 2 and 5 are empty
        Object.assign(w.W, { skipped: ['spoiler', 'gear'],
            assignment: [ans('aileron1L'), null, ans('aileron1R'), ans('elevator'), null, ans('rudder')] });
        await w.page.unskip('gear');
        assert.deepEqual([w.W.page, w.W.pos, w.W.skipped], ['identify', 1, ['spoiler']]);
        w.W.assignment[1] = null;       // nothing there: on to servo 5, not to the review
        await w.page.nextPosition();
        assert.deepEqual([w.W.page, w.W.pos], ['identify', 4]);
        w.W.assignment[4] = ans('gear');
        await w.page.nextPosition();
        assert.equal(w.W.page, 'review');
        assert.deepEqual(G.checkAssignment(G.skipElements(w.W.gen, w.W.skipped).surfaces, w.W.assignment), []);
    });
});

describe('without the unique ID of the FC', () => {
    test('the wizard does not open: no view (MANUAL slot), no read, only a message', async () => {
        const w = wizard({ ailerons: 1 }, { key: null });
        await w.page.open('build');
        assert.deepEqual([w.fc.calls, w.fc.log], [[], ['servoWizardNoFcId']]);
    });
});

describe('endpoint memory over a run with a skipped aileron', () => {
    test('the full run after it does not shorten the differential a second time', async () => {
        const build = { ailerons: 1, differential: 'endpoints' }; // ratio 0.6
        const run = async (from, assignment, skipped) => {
            const w = wizard(build, { servos: from?.fc.eeprom.servo, result: from?.db.entry.result });
            await w.pass(assignment, skipped);
            await w.apply();
            return w;
        };
        const r1 = await run(null, four);
        // measured +1: down is below the middle, 500 x 0.6 = 300 us
        assert.deepEqual(r1.fc.eeprom.servo[1], servoOf({ min: 1200 }));
        const r2 = await run(r1, [null, ...four.slice(1)], ['aileron1L']);
        assert.deepEqual(r2.fc.eeprom.servo[1], servoOf({ min: 1200 }));
        const r3 = await run(r2, four);
        assert.deepEqual(r3.fc.eeprom.servo[1], servoOf({ min: 1200 }));
    });
});

describe('first servo without a rule', () => {
    test('a flap without any function on servo 1: the placeholder keeps the outputs where they are', () => {
        const g = G.generate({ ailerons: 1, flaps: 1, butterfly: false, camberFlaps: false, fullSpanAilerons: false, snapFlaps: false });
        const m = G.buildMixer(g, [ans('flap1L'), ans('flap1R'), ...four]);
        assert.deepEqual(m.problems, []);
        // FEATURE_FLAPS (14) at 1 %, once; the flap on servo 2 needs none
        assert.deepEqual(m.rules.filter((r) => r.target < 3).map((r) => [r.target, r.input, r.rate]), [[1, 14, 1]]);
        assert.equal(Math.min(...m.rules.map((r) => r.target)), 1);
    });
});

describe('throws set in the Throws Wizard survive the next run', () => {
    // up 90 % / down 40 %: servo 1 (left, measured +1) max 1950 / min 1300; servo 2 (right,
    // measured -1) mirrored: min 1050 / max 1700
    const answers = [ans('aileron1L'), ans('aileron1R', -1), ans('elevator'), ans('rudder')];
    const set = [{ index: 1, min: 1300, max: 1950, middle: 1500, rate: 100 }, { index: 2, min: 1050, max: 1700, middle: 1500, rate: -100 }];
    const ends = (w) => [1, 2].map((i) => [w.fc.eeprom.servo[i].min, w.fc.eeprom.servo[i].max]);
    const KEPT = [[1300, 1950], [1050, 1700]];
    const NEW = [[1300, 1700], [1300, 1700]]; // symmetric with the smaller side, 200 us

    async function afterThrows(change = () => {}, servos = set) {
        const w = wizard({ ailerons: 1 });
        await w.pass(answers);
        await w.apply();
        change(w.db.entry);
        await w.page.writeDeflections(servos, {});
        return w;
    }
    async function nextRun(from, { build = { ailerons: 1 }, assignment = answers, patch = {}, skipped = [] } = {}) {
        const servos = from.fc.eeprom.servo.map((c, i) => ({ ...c, ...patch[i] }));
        const w = wizard(build, { servos, result: from.db.entry.result });
        await w.pass(assignment, skipped);
        await w.apply();
        return w;
    }

    test('kept, also over a third run, a trimmed middle and a run with the aileron skipped', async () => {
        const second = await nextRun(await afterThrows());
        assert.deepEqual(ends(second), KEPT);
        assert.deepEqual(ends(await nextRun(second)), KEPT);
        assert.deepEqual(ends(await nextRun(second, { patch: { 1: { middle: 1530 } } })), KEPT);
        const skipped = await nextRun(second, { assignment: [null, ...answers.slice(1)], skipped: ['aileron1L'] });
        assert.deepEqual(ends(skipped), KEPT);
        assert.deepEqual(ends(await nextRun(skipped)), KEPT);
    });

    test('only one side set: kept too, the other side as it was', async () => {
        assert.deepEqual(ends(await nextRun(await afterThrows(undefined, [set[0]]))), [KEPT[0], [1000, 2000]]);
    });

    test('the rest of the result stays (rules, servos, build)', async () => {
        const { build, result } = (await afterThrows()).db.entry;
        assert.deepEqual(result.servos, { aileron1L: 1, aileron1R: 2, elevator: 3, rudder: 4 });
        assert.equal(result.rules.length, 6);
        assert.equal(build.ailerons, 1);
        assert.deepEqual(Object.keys(result.throws), ['1', '2', '3', '4']);
    });

    test('one side changed since (Outputs tab): neither side is kept, both symmetric with their smaller side', async () => {
        assert.deepEqual(ends(await nextRun(await afterThrows(), { patch: { 1: { max: 1900 } } })), NEW);
        assert.deepEqual(ends(await nextRun(await afterThrows(), { patch: { 2: { min: 1100 } } })), NEW);
        assert.deepEqual(ends(await nextRun(await afterThrows(), { patch: { 1: { min: 1350 } } })), [[1350, 1650], NEW[1]]);
    });

    test('each aileron segment on its own: the inner pair changed, the outer pair stays', () => {
        const g = G.generate({ ailerons: 2 });
        // left inner, left outer, right inner, right outer on servos 1..4, all measured +1
        const a = [...['aileron1L', 'aileron2L', 'aileron1R', 'aileron2R'].map((id) => ans(id)), ans('elevator'), ans('rudder')];
        const cfg = Object.fromEntries([1, 2, 3, 4].map((i) => [i, servoOf({ min: 1300, max: 1950 })]));
        const throws = G.throwsMemory([1, 2, 3, 4].map((index) => ({ index, ...cfg[index] })),
            { aileron1L: 1, aileron2L: 2, aileron1R: 3, aileron2R: 4 }, G.differentialOf(g.build));
        cfg[3].max = 1900;
        assert.deepEqual(G.buildMixer(g, a, { servoConfig: cfg, throws }).servos.slice(0, 4).map((s) => [s.min, s.max]),
            [[1300, 1700], [1300, 1950], [1300, 1700], [1300, 1950]]);
    });

    test('one servo for both ailerons decides alone', () => {
        const g = G.generate({ ailerons: 1, singleAileron: true });
        const throws = G.throwsMemory([{ index: 1, min: 1300, max: 1950, rate: 100 }], { aileron: 1 }, G.differentialOf(g.build));
        const run = (max) => G.buildMixer(g, [ans('aileron'), ans('elevator'), ans('rudder')],
            { servoConfig: { 1: servoOf({ min: 1300, max }) }, throws }).servos[0];
        assert.deepEqual([run(1950).min, run(1950).max], [1300, 1950]);
        assert.deepEqual([run(1900).min, run(1900).max], [1300, 1700]);
    });

    test('not kept: the servos drive the other aileron', async () => {
        const assignment = [ans('aileron1R'), ans('aileron1L', -1), ...answers.slice(2)];
        assert.deepEqual(ends(await nextRun(await afterThrows(), { assignment })), NEW);
    });

    test('not kept: the servo turns the other way', async () => {
        const assignment = [ans('aileron1L', -1), ...answers.slice(1)];
        assert.deepEqual(ends(await nextRun(await afterThrows(), { assignment })), NEW);
    });

    test('not kept: another differential ratio or kind', async () => {
        assert.deepEqual(ends(await nextRun(await afterThrows(), { build: { ailerons: 1, differentialRatio: 0.5 } })), NEW);
        // by endpoints: down 200 x 0.6 = 120 us, below the middle on servo 1, above it on servo 2
        assert.deepEqual(ends(await nextRun(await afterThrows(), { build: { ailerons: 1, differential: 'endpoints' } })),
            [[1380, 1700], [1300, 1620]]);
    });

    test('the differential is the applied run\'s, not the one of a build edited since without a run', async () => {
        const from = await afterThrows((entry) => { entry.build.differentialRatio = 0.5; });
        assert.deepEqual(ends(await nextRun(from, { build: { ailerons: 1, differentialRatio: 0.5 } })), NEW);
        assert.deepEqual(ends(await nextRun(from)), KEPT);
    });

    test('a result from before the differential was recorded: the build\'s', async () => {
        assert.deepEqual(ends(await nextRun(await afterThrows((entry) => { delete entry.result.differential; }))), KEPT);
    });

    test('a failed save records nothing and writes the configs as loaded back', async () => {
        const w = wizard({ ailerons: 1 });
        await w.pass(answers);
        await w.apply();
        const loaded = JSON.parse(JSON.stringify(w.fc.servo));
        w.fc.refuses = true;
        await assert.rejects(w.page.writeDeflections(set, loaded), /refused/);
        assert.equal(w.db.entry.result.throws, undefined);
        assert.deepEqual(w.fc.servo, loaded);
        assert.deepEqual(w.fc.log, ['servoDeflectionsRestored']);
    });
});

// Generator rules: tests/servo-wizard-compensation.test.mjs. Here the page: what it hands over
// (rules and logic conditions from before the run, the stored result), and what ends on the FC.
describe('the pilot\'s butterfly compensation on the elevator, through the page', () => {
    const build = { ailerons: 1, flaps: 1 };
    const answers = ['flap1L', 'aileron1L', 'flap1R', 'aileron1R', 'elevator', 'rudder'].map((id) => ans(id));
    // the FC after a first run, plus the rule entered on the Mixer tab; elevator = servo 5.
    // next: what the build of the next run has otherwise
    async function flown(rate, change = () => {}, { build: own = {}, next = {} } = {}) {
        const first = wizard({ ...build, ...own });
        await first.pass(answers);
        await first.apply();
        const { lcRules } = first.db.entry.result;
        const rules = [...first.fc.rules, { target: 5, input: G.SW_INPUT.MAX, rate, speed: 0, condition: lcRules.butterfly }];
        const lcs = first.fc.eeprom.lc;
        change(lcs, lcRules);
        return wizard({ ...build, ...own, ...next }, { rules, lcs, servos: first.fc.eeprom.servo, result: first.db.entry.result });
    }
    const onElevator = (w) => w.fc.rules.filter((r) => r.target === 5 && r.input === G.SW_INPUT.MAX).map((r) => [r.rate, r.condition]);

    test('a first run writes none', async () => {
        const w = wizard(build);
        await w.pass(answers);
        assert.deepEqual([onElevator(w), w.W.mixer.compensation], [[], { kept: [], dropped: [], lost: [] }]);
    });

    test('tuned: kept through "identify again" and Apply, once; the stored rules are those of the FC', async () => {
        const w = await flown(-7);
        await w.pass(answers);
        await w.pass(answers);
        await w.apply();
        assert.deepEqual(onElevator(w), [[-7, w.db.entry.result.lcRules.butterfly]]);
        assert.deepEqual(w.db.entry.result.rules, w.fc.rules.map((r) => [r.target, r.input, r.rate]));
        assert.equal(w.db.entry.result.rules.length, 17, 'flaps 2 x 4, ailerons 2 x 3, elevator 1 + 1, rudder 1');
    });

    test('old default: gone from the FC, told on Apply', async () => {
        const w = await flown(-4);
        await w.pass(answers);
        assert.deepEqual([onElevator(w), w.W.mixer.compensation.dropped.map((r) => [r.target, r.rate])], [[], [[5, -4]]]);
    });

    test('old default, and the next run without butterfly: known by the stored slot, not reported as the pilot\'s', async () => {
        const w = await flown(-4, () => {}, { next: { butterfly: false } });
        await w.pass(answers);
        const { kept, dropped, lost } = w.W.mixer.compensation;
        assert.deepEqual([kept, dropped.map((r) => r.target), lost], [[], [5], []]);
    });

    test('wings skipped in the first pass (butterfly slot cleared on the FC), then taken back: kept, by the FC from before the run', async () => {
        const w = await flown(-7);
        const wing = ['flap1L', 'aileron1L', 'flap1R', 'aileron1R'];
        await w.pass([null, null, null, null, ...answers.slice(4)], wing);
        assert.deepEqual(onElevator(w), []);
        w.reload();
        await w.pass(answers);
        assert.deepEqual(onElevator(w).map(([rate]) => rate), [-7]);
    });

    test('elevator and a flap that follows it swapped since: by the stored run the pilot\'s rate is reported, not the wizard\'s flap rule', async () => {
        const w = await flown(-7, () => {}, { build: { camberFlaps: false, snapFlaps: true, fullSpanAilerons: false } });
        const swapped = answers.map((a, i) => ({ 0: answers[4], 4: answers[0] }[i] || a));
        await w.pass(swapped);
        assert.deepEqual(w.W.mixer.compensation.lost.map((r) => [r.target, r.rate]), [[5, -7]]);
    });

    test('butterfly slot used for something else since: told, also after "identify again"', async () => {
        const w = await flown(-7, (lcs, { butterfly }) => { lcs[butterfly] = lcOf({ enabled: 1, operation: 29, operandAValue: 1200 }); });
        await w.pass(answers);
        await w.pass(answers);
        assert.deepEqual([onElevator(w), w.W.mixer.compensation.lost.map((r) => [r.target, r.rate])], [[], [[5, -7]]]);
    });

    test('the checks count with the kept rule: the elevator goes down with the brake', async () => {
        const w = await flown(-7);
        await w.pass(answers);
        const runChecks = new Function('controlChecks', 'W', 'isVtol', `${cut('const runChecks = ', ';\n')}return runChecks;`)(G.controlChecks, w.W, () => false);
        assert.equal(runChecks().find((c) => c.id === 'butterfly').expected.elevator, -1);
        // a skipped element is in no check
        await w.pass([...answers.slice(0, 5), null], ['rudder']);
        assert.deepEqual(runChecks().map((c) => c.id), ['rollRight', 'rollLeft', 'pitchDown', 'butterfly', 'camberSpeed', 'camberThermal']);
    });
});

describe('camber and butterfly positions set in the Throws Wizard survive the next run', () => {
    // flap1L, aileron1L, flap1R, aileron1R, elevator, rudder on servos 1..6, all measured +1,
    // 1000..2000 around 1500: speed 10 % = 1550 us, aileron butterfly 32 % = 1660 us
    const build = { ailerons: 1, flaps: 1 };
    const answers = ['flap1L', 'aileron1L', 'flap1R', 'aileron1R', 'elevator', 'rudder'].map((id) => ans(id));
    const rateOf = (w, servo, role) => {
        const lcRules = w.db.entry.result.lcRules;
        return w.fc.rules.find((r) => r.target === servo && r.input === G.SW_INPUT.MAX && r.condition === lcRules[role])?.rate;
    };
    const copy = (x) => JSON.parse(JSON.stringify(x));

    // the Throws Wizard's save: flap1L speed to 1575 us, aileron1L butterfly to 1700 us
    async function afterPositions(set = { 1: { camberSpeed: 1575 }, 2: { butterfly: 1700 } }) {
        const w = wizard(build);
        await w.pass(answers);
        await w.apply();
        const { surfaces } = G.generate(w.db.entry.build);
        const cfg = Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [i, w.fc.servo[i]]));
        const positions = positionRules(surfaces, w.db.entry.result.servos, w.fc.rules, w.db.entry.result.lcRules);
        const outputs = loadedPositions(positions, cfg);
        Object.entries(set).forEach(([i, roles]) => Object.assign(outputs[i], roles));
        w.loaded = copy(w.fc.servo);
        w.rulesBefore = copy(w.fc.rules);
        w.save = () => w.page.writeDeflections([], cfg, changedRules(positions, cfg, outputs), positionMemory(positions, cfg, outputs));
        return w;
    }
    async function nextRun(from, { assignment = answers, patch = {}, rule = () => {} } = {}) {
        const servos = from.fc.eeprom.servo.map((c, i) => ({ ...c, ...patch[i] }));
        const rules = copy(from.fc.rules);
        rule(rules, from);
        const w = wizard(build, { servos, rules, result: from.db.entry.result });
        await w.pass(assignment);
        await w.apply();
        return w;
    }
    const setRates = (w) => [rateOf(w, 1, 'camberSpeed'), rateOf(w, 2, 'butterfly'), rateOf(w, 3, 'camberSpeed'), rateOf(w, 4, 'butterfly')];

    test('the save writes the two rules: 75 us = 15 %, 200 us = 40 %; the store has the positions', async () => {
        const w = await afterPositions();
        await w.save();
        assert.deepEqual(setRates(w), [15, 40, 10, 32]);
        assert.deepEqual(w.db.entry.result.throws[1].positions.camberSpeed, { rate: 15, us: 1575, condition: w.db.entry.result.lcRules.camberSpeed });
        assert.deepEqual(w.db.entry.result.throws[2].positions, { butterfly: { rate: 40, us: 1700, condition: w.db.entry.result.lcRules.butterfly } });
        // the FC's rules still match the result by target and input: the Throws Wizard stays open
        assert.deepEqual(w.db.entry.result.rules.map(([t, i]) => [t, i]), w.fc.rules.map((r) => [r.target, r.input]));
    });

    test('kept by the next run and the one after it', async () => {
        const w = await afterPositions();
        await w.save();
        const second = await nextRun(w);
        assert.deepEqual(setRates(second), [15, 40, 10, 32]);
        assert.deepEqual(setRates(await nextRun(second)), [15, 40, 10, 32]);
    });

    test('the flap\'s endpoint changed since: the position keeps its output, 75 us at 0.5 = 30 %, also in the run after', async () => {
        const w = await afterPositions();
        await w.save();
        const second = await nextRun(w, { patch: { 1: { max: 1750 } } });
        assert.equal(rateOf(second, 1, 'camberSpeed'), 30);
        assert.equal(rateOf(await nextRun(second), 1, 'camberSpeed'), 30);
    });

    test('not kept: the rate changed on the Mixer tab since, or the servo turns the other way', async () => {
        const w = await afterPositions();
        await w.save();
        const mixerTab = (rules, from) => {
            rules.find((r) => r.target === 1 && r.rate === 15).rate = 12;
        };
        assert.deepEqual(setRates(await nextRun(w, { rule: mixerTab })), [10, 40, 10, 32]);
        const reversed = [ans('flap1L', -1), ...answers.slice(1)];
        assert.deepEqual(setRates(await nextRun(w, { assignment: reversed })), [10, 40, 10, 32]);
    });

    test('a rule that does not read back as written: no EEPROM write, the loaded rates back', async () => {
        const w = await afterPositions();
        const eeprom = copy(w.fc.eeprom);
        w.fc.skewRule = 1;
        await assert.rejects(w.save(), /servoDeflectionsMismatch/);
        assert.deepEqual(w.fc.eeprom, eeprom);
        assert.deepEqual(w.fc.rules.map((r) => r.rate), w.rulesBefore.map((r) => r.rate));
        assert.equal(w.db.entry.result.throws, undefined);
    });

    test('armed: nothing is written, not to RAM either', async () => {
        const w = await afterPositions();
        const before = copy({ servo: w.fc.servo, rules: w.fc.rules, eeprom: w.fc.eeprom });
        w.fc.armed = true;
        await assert.rejects(w.save(), /servoDeflectionsSaveArmed/);
        assert.deepEqual({ servo: w.fc.servo, rules: w.fc.rules, eeprom: w.fc.eeprom }, before);
    });

    test('beforeSave (the unsaved record dropped) only right before the EEPROM write; refused there: loaded configs back', async () => {
        for (const [setup, called] of [[(fc) => { fc.armed = true; }, 0], [(fc) => { fc.refuses = true; }, 1], [() => {}, 1]]) {
            const w = await afterPositions();
            setup(w.fc);
            let calls = 0;
            await w.page.writeDeflections([], structuredClone(w.loaded), [], {}, () => { calls++; }).catch(() => {});
            assert.equal(calls, called);
            assert.deepEqual(w.fc.servo, w.loaded);
        }
    });

    test('a failed save writes configs and rules as loaded back and records nothing', async () => {
        const w = await afterPositions();
        w.fc.refuses = true;
        await assert.rejects(w.save(), /refused/);
        assert.deepEqual(w.fc.servo, w.loaded);
        assert.deepEqual(w.fc.rules.map((r) => r.rate), w.rulesBefore.map((r) => r.rate));
        assert.equal(w.db.entry.result.throws, undefined);
    });
});

describe('a run that was started and aborted', () => {
    const A = G.normalizeBuild({ ailerons: 1, flaps: 1, tail: 'conventional', drive: 'nose' });
    const B = G.normalizeBuild({ ailerons: 1, flaps: 2, tail: 'conventional', drive: 'twin' });
    const C = G.normalizeBuild({ ailerons: 1, tail: 'vtail', drive: 'nose' });
    // the page's own store functions on one entry
    const stored = (entry) => {
        const env = { store: null, STORE_BUILDS: '', FC: {}, presetFor: G.presetFor, readPerFc: () => entry, writePerFc: (...a) => { entry = a[3]; } };
        const source = ['function saveBuild(', 'function savedEntry(', 'function storedBuild('].map((f) => cut(f, '\n}')).join('\n');
        return new Function(...Object.keys(env), `${source}\nreturn { saveBuild, savedEntry, storedBuild };`)(...Object.values(env));
    };

    test('the result keeps the build it was applied with, also after a second aborted run', () => {
        const page = stored(null);
        page.saveBuild(A, { rules: [] });
        page.saveBuild(B);
        assert.deepEqual(page.savedEntry(), { build: B, result: { build: A, rules: [] } });
        page.saveBuild(C);
        assert.deepEqual(page.savedEntry(), { build: C, result: { build: A, rules: [] } });
        page.saveBuild(B, { rules: [1] });
        assert.deepEqual(page.savedEntry(), { build: B, result: { rules: [1] } });
    });

    test('picking a preset again brings back the build started or applied with it', () => {
        const page = stored(null);
        assert.equal(page.storedBuild(14), undefined);
        page.saveBuild(A, { rules: [] });
        page.saveBuild(B);
        assert.deepEqual(page.storedBuild(14), A);
        assert.deepEqual(page.storedBuild(26), B);
        assert.equal(page.storedBuild(28), undefined);
    });
});

describe('armed flight controller', () => {
    test('the provisional mixer is not written, not even to RAM', async () => {
        const rules = [{ target: 1, input: 0, rate: 100, speed: 0, condition: -1 }];
        const w = wizard({ ailerons: 1 }, { rules });
        w.fc.armed = true;
        await assert.rejects(w.page.ACTIONS['write-provisional'](), /servoWizardArmed/);
        assert.deepEqual(w.fc.rules, rules);
        assert.ok(!w.W.provisionalSaved);
    });

    test('the final mixer is not written, a session still running keeps its watchdog', async () => {
        const rules = [{ target: 1, input: 0, rate: 100, speed: 0, condition: -1 }];
        const w = wizard({ ailerons: 1 }, { rules });
        w.fc.armed = true;
        await assert.rejects(w.pass(four), /servoWizardArmed/);
        assert.deepEqual(w.fc.rules, rules);
        assert.equal(w.W.page, 'review');
        const action = cut("'to-control': async () => {", '\n    },');
        assert.ok(action.indexOf('isArmed()') < action.indexOf('endSession()'));
    });

    test('a save the FC would refuse is an error, not done', async () => {
        const fc = { armed: true, writes: 0 };
        const save = new Function('manualMode', 'fcIo', 'mspCall', 'MSPCodes', 't',
            `${cut('function saveToEeprom() {', '\n}')}\nreturn saveToEeprom;`)(
            { without: (fn) => fn() }, { isArmed: async () => fc.armed }, async () => { fc.writes++; }, {}, (k) => k);
        await assert.rejects(save(), /servoWizardArmed/);
        assert.equal(fc.writes, 0);
        fc.armed = false;
        await save();
        assert.equal(fc.writes, 1);
    });

    test('the pages ask for MANUAL again: before the identification and when a value is unlocked', () => {
        const start = cut('    start: async () => {', '\n    },');
        assert.ok(start.indexOf('manualMode.sync()') >= 0 && start.indexOf('manualMode.sync()') < start.indexOf('beginSession()'));
        const throws = readFileSync(new URL('../tabs/servoDeflections.js', import.meta.url), 'utf8');
        assert.match(throws, /function setUnlocked\(next\) \{[^}]*servoWizard\.fc\.manual\(true\)/);
    });

    test('MANUAL is not set while armed, but after disarming', async () => {
        const fc = { armed: true, writes: [] };
        const manual = new Function('GUI', 'fcIo', 'FC', 'MSPCodes', 'mspCall', 't', 'recordedSlot', 'updateRecovery', 'BOX_MANUAL', 'MODE_STEPS_FULL',
            `${cut('const manualMode = {', '\n};')}\nreturn manualMode;`)(
            { connected_to: 'x', log: () => {} }, { isArmed: async () => fc.armed },
            { MODE_RANGES: [{ id: 0, auxChannelIndex: 0, range: { start: 900, end: 900 } }] }, { MSP_SET_MODE_RANGE: 'set' },
            async (code, data) => { if (code === 'set') fc.writes.push(data); }, (k) => k, () => null, () => {}, 12, 48);
        await manual.want('servoWizard', true);
        assert.deepEqual(fc.writes, []);
        fc.armed = false;
        manual.armed = false; // the next watchArmed()
        await manual.sync();
        assert.deepEqual(fc.writes, [[0, 12, 0, 0, 48]]);
        await manual.want('servoWizard', false); // ends its timer
    });

    test('armed with a wizard open: MANUAL off at once, tried again without an answer, back after disarming', async (ctx) => {
        ctx.mock.timers.enable({ apis: ['setInterval'] });
        const fc = { answers: true, writes: [], recorded: null };
        const FC = { CONFIG: { armingFlags: 0 }, MODE_RANGES: [{ id: 0, auxChannelIndex: 0, range: { start: 900, end: 900 } }] };
        const armed = () => (FC.CONFIG.armingFlags & 4) !== 0;
        const manual = new Function('GUI', 'fcIo', 'FC', 'MSPCodes', 'mspCall', 't', 'recordedSlot', 'updateRecovery', 'BOX_MANUAL', 'MODE_STEPS_FULL',
            'BitHelper', 'ARMED_BIT', 'logError', `${cut('const manualMode = {', '\n};')}\nreturn manualMode;`)(
            { connected_to: 'x', log: () => {} }, { isArmed: async () => armed() }, FC, { MSP_SET_MODE_RANGE: 'set' },
            async (code, data) => {
                if (code !== 'set') return;
                if (!fc.answers) throw new Error('TIMEOUT');
                fc.writes.push(data);
            }, (k) => k, () => fc.recorded, () => {}, 12, 48, { bit_check: (v, b) => ((v >> b) & 1) === 1 }, 2, () => {});
        const tick = async () => {
            ctx.mock.timers.tick(500);
            await new Promise((r) => setImmediate(r));
        };
        const on = [0, 12, 0, 0, 48];
        const off = [0, 0, 0, 0, 0];
        await manual.want('servoWizard', true);
        await tick();
        assert.deepEqual(fc.writes, [on]);
        fc.answers = false;
        FC.CONFIG.armingFlags = 4;
        await tick();
        assert.ok(manual.slot, 'still ours without an answer');
        fc.answers = true;
        await tick();
        await tick();
        assert.deepEqual(fc.writes, [on, off]);
        FC.CONFIG.armingFlags = 0;
        await tick();
        assert.deepEqual(fc.writes, [on, off, on]);

        // the answer to setting it was lost: only recorded, and reading it back fails once
        const { slot } = manual;
        const adopts = [() => { throw new Error('TIMEOUT'); }, () => { manual.slot = slot; }];
        manual.adopt = async () => adopts.shift()();
        manual.slot = null;
        fc.recorded = slot.index;
        FC.CONFIG.armingFlags = 4;
        await tick();
        await tick();
        assert.deepEqual(fc.writes, [on, off, on, off]);
        fc.recorded = null;
        FC.CONFIG.armingFlags = 0;
        await tick();
        assert.deepEqual(fc.writes, [on, off, on, off, on]);

        await manual.want('servoWizard', false);
        FC.CONFIG.armingFlags = 4;
        await tick();
        assert.deepEqual(fc.writes, [on, off, on, off, on, off], 'no watch without a wizard');
    });

    test('MANUAL off is shown after three ticks without it, counted anew when a page asks for it', () => {
        const fc = { manual: false };
        const manual = new Function('GUI', 'fcIo', 'FC', 'recoveryRun', 'MANUAL_OFF_TICKS', 'PLATFORM',
            `${cut('const manualMode = {', '\n};')}\nreturn manualMode;`)(
            { connected_to: null }, {}, { isModeEnabled: (m) => m === 'MANUAL' && fc.manual, MIXER_CONFIG: { platformType: 1 } }, null, 3, { AIRPLANE: 1 });
        manual.sync = () => {};
        assert.deepEqual([manual.tick(), manual.tick(), manual.tick()], [false, false, true]);
        manual.want('servoWizard', true);
        assert.equal(manual.isOff(), false, 'a page that asks anew starts from zero');
        manual.tick(); manual.tick(); manual.tick();
        manual.want('deflections', true);
        assert.equal(manual.isOff(), false);
        manual.tick(); manual.tick(); manual.tick();
        manual.want('deflections', true);
        assert.equal(manual.isOff(), true, 'asking again while it already wants it changes nothing');
        fc.manual = true;
        assert.equal(manual.tick(), false);
        manual.offTicks = 5;
        manual.reset();
        assert.equal(manual.isOff(), false, 'a new tab load starts from zero');
    });
});

// tests/servo-wizard-lost-rules.test.mjs has the comparison itself; here the page: rules before
// the run, the stored result and the final mixer
describe('the pilot\'s own servo rules, through the page', () => {
    const build = { ailerons: 1, flaps: 1 };
    const answers = ['flap1L', 'aileron1L', 'flap1R', 'aileron1R', 'elevator', 'rudder'].map((id) => ans(id));
    const { MAX } = G.SW_INPUT;
    // the FC after a first run plus rules from the Mixer tab, elevator = servo 5
    async function second(own = () => [], tuned = (rule) => rule) {
        const first = wizard(build);
        await first.pass(answers);
        await first.apply();
        const { result } = first.db.entry;
        return wizard(build, { rules: [...first.fc.rules.map(tuned), ...own(result.lcRules)], lcs: first.fc.eeprom.lc, servos: first.fc.eeprom.servo, result });
    }
    // an airplane has one mixer profile
    const named = (w) => {
        assert.equal(w.W.lostRules.length, 1);
        return w.W.lostRules[0].map((r) => [r.target, r.input, r.rate, r.condition]);
    };
    const free = { target: 10, input: 18, rate: 50, speed: 0, condition: -1 };
    const onOwnCondition = { target: 1, input: MAX, rate: -30, speed: 0, condition: 40 };

    test('two of them beside the wizard\'s rules: named, also after "identify again"', async () => {
        const w = await second(() => [free, onOwnCondition]);
        await w.pass(answers);
        assert.deepEqual(named(w), [[10, 18, 50, -1], [1, MAX, -30, 40]]);
        await w.pass(answers);
        assert.deepEqual(named(w), [[10, 18, 50, -1], [1, MAX, -30, 40]]);
    });

    test('a wizard\'s rule tuned on the Mixer tab since is one of the last run: not named', async () => {
        const w = await second(() => [free], (r) => (r.target === 5 ? { ...r, rate: r.rate - 7 } : r));
        await w.pass(answers);
        assert.deepEqual(named(w), [[10, 18, 50, -1]]);
    });

    test('a clean second run names nothing', async () => {
        const w = await second();
        await w.pass(answers);
        assert.deepEqual(named(w), []);
    });

    test('elevator compensation: the old default, a tuned one and one that is lost have their own notes', async () => {
        for (const [rate, condition, list] of [[-4, null, 'dropped'], [-7, null, 'kept'], [-7, 40, 'lost']]) {
            const w = await second(({ butterfly }) => [{ target: 5, input: MAX, rate, speed: 0, condition: condition ?? butterfly }, free]);
            await w.pass(answers);
            assert.deepEqual([w.W.mixer.compensation[list].length, named(w)], [1, [[10, 18, 50, -1]]], list);
        }
    });
});
