#!/usr/bin/env node
/**
 * Servo wizard: propellers off before a reboot that frees motor outputs. The firmware gives them to
 * the servos at boot, and a servo output starts at its middle: about half throttle for an ESC there.
 * The page's own functions are cut out of tabs/servoWizard.js: the module needs the browser.
 * Outputs of the two boards: target.c of SPEEDYBEEF405WING and MATEKF405SE (maintenance-10.x), all
 * TIM_USE_OUTPUT_AUTO, S1 is entry 0. Firmware's order: pwm_mapping.c pwmBuildTimerOutputList.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { read } from './helpers/cut.mjs';
import { dataModule } from './helpers/dataModule.mjs';
import { makeHarness } from './helpers/harness.mjs';
import { motorWord } from './helpers/firmwareMotor.mjs';
import { makeMspLoader } from './helpers/mspHelperLoader.mjs';
import * as G from '../js/servoWizardGenerator.js';
import * as S from '../js/servoWizardSession.js';
import { mmixLines } from '../js/servoWizardUi.js';
import BitHelper from '../js/bitHelper.js';

// The real MSPHelper and motor rule collection: MSP2_COMMON_MOTOR_MIXER goes in as the FC's bytes
const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'servo-wizard-props-off.test.mjs', 'servo-wizard-props-off-');
const { urls, realModuleUrl, loadMspHelper } = makeMspLoader(repoRoot, rewriteAndWrite);
const mspFc = globalThis.__propsOffFc = {};
const motorMixRule = rewriteAndWrite('js/motorMixRule.js', [[/^import\s+\{ constrain \} from '\.\/helpers';$/m, 'const constrain = (v, lo, hi) => Math.min(hi, Math.max(lo, v));', 'import constrain']], 'motorMixRule-generated');
const { default: MotorMixerRuleCollection } = await import(rewriteAndWrite('js/motorMixerRuleCollection.js', [[/^import MotorMixRule from '\.\/motorMixRule';$/m, `import MotorMixRule from '${motorMixRule}';`, 'import MotorMixRule']], 'motorMixerRuleCollection-generated'));
const { default: mspHelper } = await import(loadMspHelper({ FC: dataModule('export default globalThis.__propsOffFc;'), MotorMixRule: motorMixRule, BitHelper: realModuleUrl('js/bitHelper.js') }));
const { default: MSPCodes } = await import(urls.mspCodes);
const SLOTS = 12; // MAX_SUPPORTED_MOTORS
const slots = (rules) => Array.from({ length: SLOTS }, (_, i) => rules[i] || { throttle: 0, roll: 0, pitch: 0, yaw: 0 });
const slotsOf = (...throttle) => throttle.map((v) => ({ throttle: v, roll: 0, pitch: 0, yaw: 0 }));

// fc_msp.c mspSerializeMotorMixer: U16 (value + 2) * 1000 for throttle, roll, pitch, yaw; the own profile, then the other
function motorMixerBytes(own, other) {
    const view = new DataView(new ArrayBuffer(2 * SLOTS * 8));
    [...slots(own), ...slots(other)].forEach((r, i) => [r.throttle, r.roll, r.pitch, r.yaw].forEach((v, k) => view.setUint16(i * 8 + k * 2, motorWord(v), true)));
    return view;
}

// The FC's answer through MSPHelper into FC.MOTOR_RULES, then as MSP.promise resolves it
function readMotorMixer(collection, own, other) {
    const data = motorMixerBytes(own, other);
    mspFc.MOTOR_RULES = collection;
    mspHelper.processData({ code: MSPCodes.MSP2_COMMON_MOTOR_MIXER, message_buffer: data.buffer, unsupported: 0, callbacks: [] });
    return { data };
}

const BOARDS = {
    SPEEDYBEEF405WING: [4, 4, 3, 3, 8, 8, 8, 2, 2, 2, 12],
    MATEKF405SE: [4, 4, 3, 3, 8, 8, 12, 12, 1],
};
const MOTOR = 2; // TIM_USE_MOTOR, TIM_USE_SERVO: bit numbers in the firmware's answer
const SERVO = 3;

// pwmBuildTimerOutputList with all timers on auto: { motors, servos } as entries of the board's table
function assign(timers, motorCount, servoCount) {
    const motors = [];
    const servos = [];
    const has = (list, i) => list.some((j) => timers[j] === timers[i]);
    timers.forEach((_, i) => {
        if (motors.length < motorCount && !has(servos, i)) motors.push(i);
        else if (servos.length < servoCount && !has(motors, i)) servos.push(i);
    });
    return { motors, servos };
}

const newMapping = new Function('BitHelper', `${read('js/outputMapping.js').replace(/^import .*$/m, '').replace(/^export default .*$/m, '')}\nreturn OutputMappingCollection;`)(BitHelper);
function mapping(timers, motorCount, servoCount) {
    const map = newMapping();
    timers.forEach((timerId) => map.put({ timerId, usageFlags: (1 << MOTOR) | (1 << SERVO), specialLabels: 0 }));
    const { motors, servos } = assign(timers, motorCount, servoCount);
    motors.forEach((i, n) => map.setDirectAssignment(i, MOTOR, n + 1));
    servos.forEach((i, n) => map.setDirectAssignment(i, SERVO, n + 1));
    return map;
}

const tab = read('tabs/servoWizard.js');
const part = (start, end) => { const i = tab.indexOf(start); assert.ok(i >= 0, start); return tab.slice(i, tab.indexOf(end, i) + end.length); };
const motors = (n) => Array.from({ length: n }, () => ({ throttle: 1, roll: 0, pitch: 0, yaw: 0 }));

/*
 * now: motors in the FC's rules, or its motor slots; other: motor slots of the other mixer profile; plan: motors of the build; booted: motor outputs since the last boot
 * (default as now); backup: motor rules of the backup (undefined: no backup yet); drive: the page's own
 * plan for a build with it instead of `plan`; reported: the FC tells its outputs; version: the backup's
 */
function wizard({ now, plan, booted = now, backup, other = [], board = 'MATEKF405SE', page = 'reboot', mixerProfile = 0, target = 'reboot', enableOutput = false, resumed = false, provisionalSaved = false, drive = null,
    reported = true, serialBus = false, version = 2 } = {}) {
    const log = [];
    const said = [];
    const copy = (x) => JSON.parse(JSON.stringify(x));
    const servo = (middle, reversible = 0) => ({ min: 1000, max: 2000, middle, rate: 100, reversible });
    const lc = (operandAValue) => ({ ...G.EMPTY_LOGIC_CONDITION, enabled: 1, operandAValue });
    // the FC: motor slots as they are, unused ones too
    const fc = { motors: slots(Array.isArray(now) ? now : motors(now)), servo: [servo(1500), servo(1480)], lc: [lc(1), lc(2)], saved: null, profile: 0, platformType: 1 };
    let lcRead = copy(fc.lc);
    const W = { build: drive ? { drive } : {}, outputsReported: reported, stopped: false, lcTouched: [], otherRules: [], pose: null, gen: { servoCount: 3, surfaces: [] }, page, safety: {}, mixerProfile, enableOutput, resumed, provisionalSaved,
        motorSlots: Array.isArray(backup) ? 4 : 0, backup: backup === undefined ? null : { version, motorRules: backup, mixer: { platformType: 1, appliedMixerPreset: 26 }, servoRules: [], servoConfig: copy(fc.servo), logicConditions: copy(fc.lc) },
        session: { pending: true, restore: async () => { log.push('servos stop'); } } };
    const noop = async () => {};
    // what loadState reads after connecting
    const connect = () => {
        own.takeMotorMixer(readMotorMixer(env.FC.MOTOR_RULES, fc.motors, other ?? []));
        if (other === null) W.otherMotorRules = null;
    };
    const env = { ...G, ...S, W, WIZARD_HAS_FLAPS: false, FIRST_SERVO: 1, MSPCodes: { MSP2_INAV_MIXER: 'MIXER' }, mspCall: async () => { env.FC.MIXER_CONFIG.platformType = fc.platformType; },
        fcIo: { mixerProfile: async () => { if (fc.profile === null) throw new Error('No answer'); return fc.profile; }, isArmed: async () => false, readServoConfig: async () => copy(fc.servo) }, outputOff: () => false, manualMode: { sync: noop },
        FC: { OUTPUT_MAPPING: board ? mapping(BOARDS[board], booted, 3) : newMapping(), motorsUseTimers: () => !serialBus, MOTOR_RULES: new MotorMixerRuleCollection(), SERVO_CONFIG: fc.servo, MIXER_CONFIG: { yawMotorDirection: 0, platformType: 1 } },
        PLATFORM: { AIRPLANE: 1 }, writeServoConfigs: async (c) => { fc.servo = copy(c); log.push('servos back'); }, backupSlots: (slots) => slots.map((index) => ({ index, ...W.backup.logicConditions[index] })),
        writeLogicConditionSlots: async (list) => { list.forEach(({ index, ...c }) => { fc.lc[index] = c; }); }, loadLogicConditions: async () => { lcRead = copy(fc.lc); }, readLogicConditionsPlain: () => lcRead,
        continueTarget: async () => target, makeBackup: () => { log.push('backup'); return { version: 2, motorRules: own.readMotorRulesPlain() }; }, currentFcPlain: () => ({}), isSitl: () => !board, problemText: (p) => `${p.code} ${p.count} ${p.limit}`, readServoRulesPlain: () => G.provisionalMixer(3), saveBuild: () => {},
        t: (k, a = []) => `[${[k, ...a].join('|')}]`, plain: (k, a) => `[${[k, ...a].join('|')}]`, warningP: (x) => `<warn>${x}</warn>`, lostMotorsNote: () => '', errorP: (x) => `<error>${x}</error>`, helpIcon: () => '',
        toggleRow: (attr, name, on) => `<toggle ${name} ${on}>`, button: (action, label, cls, disabled = false) => `<button ${action}${disabled ? ' off' : ''}>`,
        smixLines: () => [], mmixLines, mixerSetLines: () => [], presetFor: () => 0, cliBlock: (lines) => lines.join(';'),
        ...(drive ? {} : { motorProblems: () => (W.ownMotorRules && W.otherMotorRules ? [] : [{ code: 'MOTOR_RULES_UNKNOWN' }]), motorPlanFor: () => ({ rules: motors(plan), write: plan !== now, slots: 12, outputs: G.motorOutputCount(motors(plan), other ?? []) }) }),
        logError: (e) => { throw e; }, stopWatchdog: () => { log.push('watchdog off'); }, saveRun: (phase) => { log.push(`run ${phase}`); }, clearRun: () => {}, hideView: () => {}, GUI: { log: (x) => { said.push(x); } },
        restoreBackupToFc: async () => {
            if (W.motorSlots > 0 && Array.isArray(W.backup.motorRules)) S.motorRestoreWrites(W.backup.motorRules, W.motorSlots).forEach(({ index, ...r }) => { fc.motors[index] = r; });
            log.push('restored');
        },
        // both profiles read back: servo-wizard-profile-switch.test.mjs
        requireOtherProfile: noop, readBeforeRun: noop, requirePlanned: noop, releasePose: noop, errorText: (e) => e.message,
        saveToEeprom: async () => { fc.saved = copy({ servo: fc.servo, lc: fc.lc }); log.push('saved'); }, rebootFc: () => { log.push('reboot'); connect(); },
        // an airplane; its build and servo count stay as given above
        isVtol: () => false, withFcWiring: (b) => b, fcWiring: () => null, generateForFc: () => W.gen,
        setMixerConfigForBuild: () => {}, putServoRules: () => {}, saveMixerConfig: noop, sendServoRules: noop, writePwmOutput: noop, readUptime: async () => 1,
        writeMotorRules: async (rules) => { rules.forEach(({ index, ...r }) => { fc.motors[index] = r; }); log.push('motors'); }, beginSession: async () => { log.push('session'); }, startWatchdog: () => {}, gotoPosition: noop };
    env.FC.MOTOR_RULES.setMotorCount(SLOTS);
    const functions = ['function readMotorRulesPlain(', 'function takeMotorMixer(', 'function preflightProblems(', 'function requireMotorRules(', 'async function requireRunProfile(', 'function motorPlanLines(', 'function helpButton(', 'function backupMotorCount(', 'function motorPads(', 'function motorsFreed(', 'function abortFrees(', 'async function holdAbort(', 'function contentReboot(', 'function contentInterrupted(',
        'async function freeServosDisarmed(', 'async function abortAndRestore(',
        'function provisionalFrees(', 'function toReboot(', 'async function restoreRunRam(', 'function motorPlanWrites(', 'function startBuildRun(', 'function skipServoPages(', 'function rebootHtml(', 'async function markBoot(', 'function endRun(', ...(drive ? ['function motorSign(', 'function motorPlanFor(', 'function motorProblems('] : [])];
    const constants = ['const motorCount = ', 'const motorSlotsKnown = ', 'const abortAsks = ', 'const otherMotors = ', 'const motorBuild = ', 'const freedText = ', 'const bootedWithMore = ', 'const fewerMotorRules = ', 'const plainMotorRule = ', 'const motorRulesBefore = ', 'const onAirplane = ', 'const restoresOldMotors = ', 'const outputWanted = ', 'const rebootFrees = ', 'const rebootAsks = ', 'const provisionalReady = ', 'const propRow = ', 'const abortButton = '];
    const source = [...functions.map((s) => part(s, '\n}')), ...constants.map((s) => part(s, ';\n')),
        `const ACTIONS = { ${["    'build-next': async () => {", "    'write-provisional': async () => {", '    start: async () => {', '    resume: async () => {'].map((s) => part(s, '\n    },')).join('\n')} };`].join('\n');
    const own = new Function(...Object.keys(env), `${source}; return { ACTIONS, contentReboot, contentInterrupted, abortAndRestore, motorPlanFor, motorPlanWrites, takeMotorMixer, readMotorRulesPlain, motorPlanLines };`)(...Object.values(env));
    connect();
    return { W, fc, log, said, ...own };
}

const PADS = 'servoWizardMotorOutputsFreedPads';
const GENERAL = '[servoWizardMotorOutputsFreed]';

// The text, then the confirmation, then the button
function inOrder(html, text, button) {
    const at = [`<warn>${text}</warn>`, '<toggle prop false>', `<button ${button} off>`].map((x) => html.indexOf(x));
    assert.ok(at[0] >= 0 && at[0] < at[1] && at[1] < at[2], html);
}

// The page asks, the button is off, the action refuses; with the confirmation both go on
async function asks(s, text) {
    inOrder(s.contentReboot(), text, 'write-provisional');
    await assert.rejects(s.ACTIONS['write-provisional'](), { message: text });
    assert.deepEqual(s.log.filter((x) => x !== 'backup'), [], 'nothing written');
    s.W.safety.prop = true;
    assert.match(s.contentReboot(), /<button write-provisional>/);
    await s.ACTIONS['write-provisional']();
    assert.equal(s.log.at(-1), 'reboot');
}

test('freesMotorOutputs: fewer than any of the counts before; an unknown count counts as yes', () => {
    const frees = S.freesMotorOutputs;
    for (const [before, after] of [[[4], 2], [[4], 1], [[2], 1], [[1], 0], [[2, 4], 2], [[2, 2, 4], 3]]) assert.equal(frees(before, after), true, `${before} to ${after}`);
    for (const [before, after] of [[[2], 2], [[1], 2], [[0], 0], [[2, 0], 2]]) assert.equal(frees(before, after), false, `${before} to ${after}`);
    for (const [before, after] of [[[null], 2], [[2, null], 2], [[undefined], 0], [[NaN], 2], [[2], null]]) assert.equal(frees(before, after), true, `${before} to ${after}`);
});

// By hand from mixer.c computeMotorCount: slots used in either profile, up to the first one used in none
test('motor outputs at boot: both profiles together, slot by slot', () => {
    for (const [own, other, count] of [
        [[1, 1], [1, 0, 0, 1, 1], 2], [[1], [1, 0, 0, 1, 1], 1], [[1, 1], [1, 0, 1], 3], [[0, 0, 0, 0, 1], [1, 1, 1, 1], 5], [[1], [1, 1, 1, 1], 4],
        [[0, 0, 0, 0, 1], [], 0], [[-1, -1, -1, -1, 1], [], 5], [[1, 0, 1], [], 1], [[], [], 0],
    ]) {
        const s = wizard({ now: slotsOf(...own), plan: 1, other: slotsOf(...other) });
        assert.equal(G.motorOutputCount(s.W.ownMotorRules, s.W.otherMotorRules), count, `${own} / ${other}`);
    }
});

describe('an unused motor slot before a used one', () => {
    test('refused before anything is backed up, the slot named', async () => {
        for (const [now, drive, empty, used] of [[[0, 0, 0, 0, 1], 'pusher', 0, 4], [[0, 0, 0, 0, 1], 'twin', 0, 4], [[1, 0, 1], 'nose', 1, 2], [[1, 0, 1], 'none', 1, 2], [[-1, 0, 0, 1], 'twin', 1, 3]]) {
            for (const other of [[], slotsOf(1, 1, 1, 1)]) {
                const s = wizard({ now: slotsOf(...now), drive, other, page: 'build' });
                assert.equal(s.readMotorRulesPlain().length, now.filter(Boolean).length, 'the collection has no gap any more');
                await assert.rejects(s.ACTIONS['build-next'](), { message: `MOTOR_SLOT_GAP ${empty} ${used}` });
                assert.deepEqual([s.W.page, s.W.backup, s.log], ['build', null, []]);
            }
        }
    });

    test('accepted: placeholders (throttle -1), unused slots at the end, a gap in the other profile only', async () => {
        for (const [now, other] of [[[-1, -1, -1, -1, 1], []], [[1, -1, 1], []], [[1], []], [Array(12).fill(1), []], [[], []], [[1, 1], [1, 0, 1]], [[1, 1], [0, 0, 0, 0, 1]]]) {
            const s = wizard({ now: slotsOf(...now), drive: 'none', other: slotsOf(...other), page: 'build' });
            await s.ACTIONS['build-next']();
            assert.deepEqual(s.log.filter((x) => x === 'backup'), ['backup'], `${now} / ${other}`);
        }
    });

    // Own 2 motors to 1. The other profile's slots 3 and 4 count for nothing: 2 outputs before, 1 after
    test('in the other profile: asked by the reboot page and by "Abort and restore"', async () => {
        const other = slotsOf(1, 0, 0, 1, 1);
        await asks(wizard({ now: 2, drive: 'nose', other, backup: motors(1), resumed: true }), `[${PADS}|S2]`);
        const back = wizard({ now: 2, drive: 'twin', other, backup: motors(1), provisionalSaved: true, page: 'identify' });
        await back.abortAndRestore();
        assert.equal(back.W.page, 'interrupted');
        inOrder(back.contentInterrupted(), `[${PADS}|S2]`, 'abort');
    });

    // Slot 1 of the own profile and slot 2 of the other: 3 outputs with either build
    test('in the other profile: no loop, neither by the count nor by what the FC booted with', async () => {
        const s = wizard({ now: 2, drive: 'twin', booted: 3, other: slotsOf(1, 0, 1), page: 'safety', provisionalSaved: true, resumed: true, backup: motors(2) });
        await s.ACTIONS.start();
        assert.equal(s.W.page, 'identify');
        const more = wizard({ now: 2, drive: 'twin', booted: 4, page: 'safety', provisionalSaved: true, resumed: true, backup: motors(2) });
        await more.ACTIONS.start();
        assert.equal(more.W.page, 'identify');
    });
});

test('fewer motors in the own profile, the other one keeps the outputs: the reboot page and "Abort and restore" ask all the same', async () => {
    // the wizard changes no motor rules then, but a run of an earlier version did
    await asks(wizard({ now: 2, drive: 'nose', other: motors(4), booted: 4, backup: motors(1), resumed: true }), GENERAL);
    const back = wizard({ now: 2, drive: 'twin', other: motors(4), backup: motors(1), provisionalSaved: true, page: 'identify' });
    await back.abortAndRestore();
    assert.equal(back.W.page, 'interrupted');
    inOrder(back.contentInterrupted(), GENERAL, 'abort');
});

test('the provisional mixer may be saved: no way back to the build, whose backup would be that mixer', () => {
    assert.match(wizard({ now: 1, plan: 1 }).contentReboot(), /<button back-build>/);
    const html = wizard({ now: 1, plan: 1, backup: motors(1), provisionalSaved: true }).contentReboot();
    assert.match(html, /<button abort>/);
    assert.doesNotMatch(html, /back-build/);
});

test('both reads of the motor mixer take the answer, not FC.MOTOR_RULES', () => {
    assert.match(part('async function loadState(', '\n}'), /takeMotorMixer\(await mspCall\(MSPCodes\.MSP2_COMMON_MOTOR_MIXER\)\);/);
    // the restore reads both profiles back (requirePlanned)
    assert.match(part('async function readProfiles(', '\n}'), /const motorAnswer = await read\(MSPCodes\.MSP2_COMMON_MOTOR_MIXER\);[\s\S]*takeMotorMixer\(motorAnswer\);/);
    assert.deepEqual(S.motorMixerSlots(new DataView(new ArrayBuffer(0)), 12), { own: null, other: null }, 'not read: not known, so asked');
});

test('CLI lines: mmix up to the last slot used before or after, not all twelve', () => {
    const lines = (now, drive) => wizard({ now, drive }).contentReboot().match(/mmix \d+ -?\d/g) || [];
    assert.deepEqual(lines(4, 'nose'), ['mmix 0 1', 'mmix 1 0', 'mmix 2 0', 'mmix 3 0']);
    assert.deepEqual(lines(1, 'twin'), ['mmix 0 1', 'mmix 1 1']);
    assert.deepEqual(lines(1, 'nose'), []);
    assert.match(part('function contentControl(', '\n}'), /\.\.\.motorPlanLines\(W\.motorPlan\)/);
});

// docs/VTOL.md: the pusher of a VTOL on slot 5, its lift motors 1 to 4 in the other mixer profile
describe('placeholders (throttle -1): a running motor stays on its slot', () => {
    const LIFT = motors(4);
    const at = (rules) => rules.map((r) => r.throttle).slice(0, 6);
    const PROBLEM = 'MOTOR_PLACEHOLDERS undefined undefined';

    test('one running motor, one-motor build: nothing is written, also after "Abort and restore"', async () => {
        for (const now of [[-1, -1, -1, -1, 1], [-1, 1], [1, -1]]) {
            for (const other of [[], LIFT]) {
                const s = wizard({ now: slotsOf(...now), drive: 'pusher', other, booted: Math.max(now.length, other.length), page: 'build' });
                await s.ACTIONS['build-next']();
                const before = JSON.stringify(s.fc.motors);
                assert.deepEqual(s.motorPlanFor(s.W.build), { rules: slotsOf(...now), write: false, slots: 0, outputs: Math.max(now.length, other.length) });
                s.W.page = 'reboot';
                s.W.safety.prop = true;
                await s.ACTIONS['write-provisional']();
                assert.equal(JSON.stringify(s.fc.motors), before, 'the provisional mixer, and "Apply" writes the same plan');
                await s.abortAndRestore();
                assert.equal(JSON.stringify(s.fc.motors), before);
            }
        }
    });

    test('with roll, pitch or yaw weights: that rule is named and cleaned on its slot, its throttle and the placeholders stay', async () => {
        for (const [slot, now] of [[4, [-1, -1, -1, -1, 0.9]], [1, [-1, 0.9]], [0, [0.9, -1]], [0, [0.9]]]) {
            for (const weight of [{ roll: 0.5 }, { pitch: -0.5 }, { yaw: 0.3 }]) {
                const dirty = slotsOf(...now);
                dirty[slot] = { ...dirty[slot], ...weight };
                const s = wizard({ now: dirty, drive: 'nose', booted: now.length, page: 'build' });
                for (const drive of ['nose', 'none']) assert.deepEqual(G.lostMotorRules({ drive }, dirty), [{ motor: slot + 1, ...dirty[slot] }]);
                await s.ACTIONS['build-next']();
                s.W.page = 'reboot';
                s.W.safety.prop = true;
                await s.ACTIONS['write-provisional']();
                assert.deepEqual(s.fc.motors, slots(slotsOf(...now)));
                assert.deepEqual(s.motorPlanFor(s.W.build).write, false, '"Apply" leaves it');
                s.W.safety.prop = true;
                s.W.page = 'interrupted';
                await s.abortAndRestore();
                assert.deepEqual(s.fc.motors, slots(dirty), 'as before the run, weight and all');
            }
        }
    });

    test('a placeholder with weights of its own is left alone, and does not count as a leftover', () => {
        const rules = [{ throttle: -1, roll: 0.5, pitch: 1, yaw: -1 }, ...slotsOf(1)];
        assert.deepEqual(G.planMotorRules({ drive: 'nose' }, rules), { rules, write: false, slots: 0 });
        assert.deepEqual(G.lostMotorRules({ drive: 'nose' }, rules), []);
    });

    test('no motor, too many or too few running: refused before any backup', async () => {
        const roll = slotsOf(-1, 1, 1, 1).map((r) => ({ ...r, roll: r.throttle > 0 ? 0.5 : 0 }));
        for (const [now, drive] of [[slotsOf(1, -1, 1), 'nose'], [slotsOf(-1, 1, 1), 'pusher'], [slotsOf(1, 1, -1), 'nose'], [slotsOf(-1, -1), 'nose'], [roll, 'twin'], [slotsOf(-1, 1), 'twin']]) {
            const s = wizard({ now, drive, page: 'build' });
            await assert.rejects(s.ACTIONS['build-next'](), { message: PROBLEM }, `${at(now)} ${drive}`);
            assert.deepEqual([s.W.page, s.W.backup, s.log], ['build', null, []]);
        }
    });

    test('without placeholders as before: a Quad X becomes one motor; twins behind placeholders stay', async () => {
        const quad = wizard({ now: 4, drive: 'nose', page: 'build' });
        await quad.ACTIONS['build-next']();
        assert.deepEqual(quad.motorPlanFor(quad.W.build).rules, slotsOf(1));
        const twin = slotsOf(-1, -1, 1, 1);
        twin[2].yaw = 0.3;
        twin[3].yaw = -0.3;
        const dirty = twin.map((r, i) => (i > 1 ? { ...r, roll: 0.5 } : r));
        const clean = wizard({ now: dirty, drive: 'twin', page: 'build' });
        await clean.ACTIONS['build-next']();
        assert.deepEqual(clean.motorPlanFor(clean.W.build).rules, twin);
        const s = wizard({ now: twin, drive: 'twin', page: 'build' });
        await s.ACTIONS['build-next']();
        assert.deepEqual(s.motorPlanFor(s.W.build).rules, twin);
    });
});

describe('the motor mixer could not be read: refused, never taken for a mixer without motors', () => {
    const UNKNOWN = { message: 'MOTOR_RULES_UNKNOWN undefined undefined' };
    for (const list of ['ownMotorRules', 'otherMotorRules']) {
        test(list, async () => {
            for (const now of [slotsOf(-1, -1, -1, -1, 1), motors(4), slotsOf(0, 0, 0, 0, 1)]) {
                const s = wizard({ now, drive: 'nose', other: motors(4), page: 'build' });
                s.W[list] = null;
                await assert.rejects(s.ACTIONS['build-next'](), UNKNOWN);
                assert.equal(s.W.backup, null);
                // a run that goes on after the failed read
                Object.assign(s.W, { backup: { version: 2, motorRules: slotsOf(1) }, provisionalSaved: true });
                s.W.safety.prop = true;
                for (const action of ['resume', 'start', 'write-provisional']) await assert.rejects(s.ACTIONS[action](), UNKNOWN, action);
                assert.deepEqual([s.log, s.fc.motors], [['servos stop'], slots(now)], 'only "Continue" lets go of the servos, nothing else written');
            }
        });
    }
});

describe('"Continue" of a run of an earlier version, which moved the only motor to slot 1', () => {
    const old = { now: 1, version: 1, provisionalSaved: true, resumed: true, page: 'interrupted' };

    test('the motor goes back to its slot', async () => {
        for (const [backup, other] of [[slotsOf(-1, -1, -1, -1, 1), motors(4)], [slotsOf(-1, 1), []]]) {
            const s = wizard({ ...old, backup, other, booted: Math.max(1, other.length), drive: 'pusher' });
            assert.match(s.contentInterrupted(), /<button resume>/);
            // the page says that "Continue" overwrites mixer changes made since the run began
            assert.match(s.contentInterrupted(), /\[servoWizardContinueOverwrites\]/);
            await s.ACTIONS.resume();
            assert.equal(s.W.page, 'reboot');
            s.W.safety.prop = true;
            await s.ACTIONS['write-provisional']();
            assert.deepEqual(s.fc.motors, slots(backup));
        }
    });

    test('rules before the run that are refused now: only "Abort and restore" is left', async () => {
        for (const [backup, other, drive, code] of [[slotsOf(-1, 1), [], 'twin', 'MOTOR_PLACEHOLDERS'], [slotsOf(-1, 1, 1), [], 'nose', 'MOTOR_PLACEHOLDERS'], [motors(4), motors(4), 'nose', 'OTHER_PROFILE_MOTORS']]) {
            const s = wizard({ ...old, backup, other, drive });
            assert.match(s.contentInterrupted(), new RegExp(`<error>\\[servoWizardContinueRefused\\|${code} .*<button abort.*<button resume off>`, 's'));
            s.W.safety.prop = true;
            for (const action of ['resume', 'start', 'write-provisional']) await assert.rejects(s.ACTIONS[action](), { message: `${code} undefined undefined` }, action);
            assert.deepEqual(s.log, ['servos stop']); // "Continue"
            s.W.safety.prop = true;
            await s.abortAndRestore();
            assert.deepEqual(s.fc.motors.slice(0, backup.length), backup);
        }
    });

    test('connected again with such a run: the page with "Abort and restore", not the one it was on', async () => {
        for (const [problems, page] of [[[{}], 'interrupted'], [[], 'reboot']]) {
            const W = { recovery: true, build: {}, buildFc: 1, resumed: true, backup: {} };
            const env = { W, fcKey: () => 1, FC: { MIXER_CONFIG: {} }, showView: () => {}, guarded: (f) => f(), loadState: async () => {}, generateForFc: () => ({}), motorProblems: () => problems, skipServoPages: () => {} };
            await new Function(...Object.keys(env), `${part('async function open(', '\n}')}\nreturn open;`)(...Object.values(env))('reboot');
            assert.equal(W.page, page);
        }
    });
});

// The switch to the other mixer profile: its motor rules, a Quad X here, are the ones MSP writes then
describe('another mixer profile than that of the run: nothing is written to it', () => {
    const run = { now: motors(4), other: slotsOf(-1, -1, -1, -1, 1), backup: slotsOf(-1, -1, -1, -1, 1), drive: 'pusher', provisionalSaved: true, resumed: true };
    const OTHER = { message: '[servoWizardOtherMixerProfile|1]' };
    const NO_AIRPLANE = { message: '[servoWizardNoAirplaneProfile]' };

    for (const [name, patch, platformType, error] of [['the profile is in the run record', {}, 1, OTHER], ['a record of an earlier version, no airplane active', { mixerProfile: null, version: 1 }, 0, NO_AIRPLANE]]) {
        test(name, async () => {
            for (const action of ['build-next', 'resume', 'start', 'write-provisional']) {
                const s = wizard({ ...run, ...patch, ...(action === 'build-next' ? { other: [], drive: 'none' } : {}), page: 'interrupted' });
                Object.assign(s.fc, { profile: 1, platformType });
                s.W.safety.prop = true;
                await assert.rejects(s.ACTIONS[action](), error, action);
                // "Continue" lets go of the servos first
                assert.deepEqual([s.log, s.fc.motors, s.W.page], [action === 'resume' ? ['servos stop'] : [], slots(motors(4)), 'interrupted'], action);
            }
            for (const page of ['identify', 'interrupted']) {
                const s = wizard({ ...run, ...patch, page });
                Object.assign(s.fc, { profile: 1, platformType });
                s.W.safety.prop = true;
                s.fc.servo[0] = { ...s.fc.servo[0], middle: 1750, rate: 0 }; // a pose
                await assert.rejects(s.abortAndRestore(), error);
                assert.deepEqual(s.log, ['watchdog off', 'run restore', 'servos stop', 'servos back'], 'the servos are free, nothing else');
                assert.deepEqual([s.fc.motors, s.W.page, s.fc.servo[0].middle], [slots(motors(4)), 'interrupted', 1500]);
            }
        });
    }

    test('back in the profile of the run, or a record of an earlier version with an airplane active: it goes on', async () => {
        for (const mixerProfile of [0, null]) {
            const s = wizard({ ...run, now: 1, other: motors(4), mixerProfile, page: 'interrupted' });
            await s.ACTIONS.resume();
            assert.equal(s.W.page, 'reboot');
            s.W.safety.prop = true;
            await s.ACTIONS['write-provisional']();
            assert.deepEqual(s.fc.motors, slots(run.backup));
        }
    });

    test('the switch flips between the page and the click', async () => {
        const s = wizard({ now: 2, drive: 'nose', page: 'build' });
        await s.ACTIONS['build-next']();
        s.W.safety.prop = true;
        s.fc.profile = 1;
        await assert.rejects(s.ACTIONS['write-provisional'](), OTHER);
        assert.ok(!s.log.includes('motors') && !s.log.includes('reboot'));
        assert.equal(s.W.provisionalSaved, false);
    });

    test('asked right before each group of writes: "Apply", the final mixer in RAM, the restore, the save of the provisional mixer; in the run record', async () => {
        const last = (source, write) => { const i = source.indexOf(write); assert.ok(i > 0, write); return source.slice(source.lastIndexOf('await ', i - 1), i).trim(); };
        assert.equal(last(part('    apply: async () => {', '\n    },'), 'setMixerConfigForBuild();'), 'await requireRunProfile();');
        assert.equal(last(part('async function writeFinalToRam(', '\n}'), 'setMixerConfigForBuild();').split('\n')[0], 'await requireRunProfile();');
        assert.equal(last(part('async function restoreBackupToFc(', '\n}'), 'Object.assign(FC.MIXER_CONFIG').split('\n')[0], 'await requireRunProfile();');
        // and both profiles read back right before every save: the switch may flip during the writes, and back
        for (const step of ["    'write-provisional': async () => {", '    apply: async () => {']) assert.match(last(part(step, '\n    },'), 'await saveToEeprom();'), /^await requirePlanned\(\{/);
        const apply = part('    apply: async () => {', '\n    },');
        assert.ok(apply.indexOf('requireRunProfile') < apply.indexOf('freeServosDisarmed'), 'and before anything else of "Apply"');
        const control = part("    'to-control': async () => {", '\n    },');
        assert.ok(control.includes('requireRunProfile') && control.indexOf('requireRunProfile') < control.indexOf('endSession'));
        assert.match(part('function saveRun(', '\n}'), /mixerProfile: W\.mixerProfile/);
        assert.match(tab, /W\.mixerProfile = Number\.isInteger\(run\.mixerProfile\) \? run\.mixerProfile : null;/);
    });
});

test('"Propeller removed" ticked for "Abort and restore": "Continue" does not take it to the safety page', async () => {
    const s = wizard({ now: 1, drive: 'nose', backup: motors(1), provisionalSaved: true, page: 'interrupted', target: 'safety' });
    s.W.safety.prop = true;
    await s.ACTIONS.resume();
    assert.deepEqual([s.W.page, s.W.safety.prop], ['safety', false]);
});

test('"Propeller removed" ticked before a stop that fails does not count for the next try, nor twice', async () => {
    const s = wizard({ now: 2, plan: 2, backup: motors(1), provisionalSaved: true, page: 'identify' });
    s.W.safety.prop = true; // of the safety page
    const restore = s.W.session.restore;
    s.W.session.restore = async () => { throw new Error('timeout'); };
    await assert.rejects(s.abortAndRestore(), { message: 'timeout' });
    s.W.session.restore = restore;
    assert.match(s.contentInterrupted(), /<button abort off>/);
    await assert.rejects(s.abortAndRestore(), { message: `[${PADS}|S2]` });
    // ticked there, but this try fails too
    s.W.safety.prop = true;
    s.fc.profile = null;
    await assert.rejects(s.abortAndRestore(), { message: 'No answer' });
    s.fc.profile = 0;
    await assert.rejects(s.abortAndRestore(), { message: `[${PADS}|S2]` });
    assert.ok(!s.log.includes('restored') && !s.log.includes('reboot'));
    s.W.safety.prop = true;
    await s.abortAndRestore();
    assert.deepEqual(s.log.slice(-3), ['restored', 'saved', 'reboot']);
});

test('an abort that failed on the way, then "Continue": no word that the reboot is missing', async () => {
    const s = wizard({ now: 2, drive: 'twin', booted: 2, backup: motors(2), provisionalSaved: true, page: 'identify' });
    s.W.provisionalBoot = { uptime: 1, at: 1 };
    s.W.session.restore = async () => { throw new Error('timeout'); };
    await assert.rejects(s.abortAndRestore());
    await assert.rejects(s.ACTIONS.resume(), { message: 'timeout' }, 'the servos are not free yet');
    s.W.session.restore = async () => true;
    await s.ACTIONS.resume();
    assert.doesNotMatch(s.contentReboot(), /RebootMissing/);
});

test('a resumed run whose motor rules differ from the plan (changed on the Mixer tab meanwhile): reboot and safety page say that continuing overwrites them', () => {
    const NOTE = '<warn>[servoWizardContinueOverwrites]</warn>';
    assert.ok(wizard({ now: 1, plan: 2, resumed: true, backup: motors(1) }).contentReboot().includes(NOTE));
    assert.ok(!wizard({ now: 2, plan: 2, resumed: true, backup: motors(2) }).contentReboot().includes(NOTE), 'rules as planned');
    assert.ok(!wizard({ now: 1, plan: 2, backup: motors(1) }).contentReboot().includes(NOTE), 'not resumed');
    // the safety page, where a resumed run lands after a reboot of its own, under the same condition
    assert.match(part('function contentSafety(', '\n}'), /\$\{W\.resumed && motorPlanFor\(W\.build\)\.write \? lostMotorsNote\(W\.build\) \+ warningP\(t\('servoWizardContinueOverwrites'\)\) : ''\}/);
});

test('a backup of an earlier version: its motor slots are not known, so asked, with a word on checking them', async () => {
    const run = { now: 2, drive: 'twin', booted: 2, backup: motors(2), provisionalSaved: true, page: 'interrupted' };
    for (const version of [1, null]) {
        const s = wizard({ ...run, version });
        inOrder(s.contentInterrupted(), GENERAL, 'abort');
        assert.match(s.contentInterrupted(), /<warn>\[servoWizardMotorSlotsCheck\]<\/warn>/);
        await assert.rejects(s.abortAndRestore(), { message: GENERAL });
        s.W.safety.prop = true;
        await s.abortAndRestore();
        assert.deepEqual([s.log.at(-1), s.said], ['reboot', ['[servoWizardRestored]', '[servoWizardMotorSlotsCheck]']]);
    }
    const s = wizard(run);
    assert.doesNotMatch(s.contentInterrupted(), /Freed|SlotsCheck|abort off/);
    await s.abortAndRestore();
    assert.deepEqual(s.said, ['[servoWizardRestored]']);
});

describe('motors in the other mixer profile too (a VTOL)', () => {
    test('own motor rules that would change: refused before any backup', async () => {
        const dirty = slotsOf(-1, -1, -1, -1, 1);
        dirty[4].roll = 0.5;
        // the first one: a copy of the quad's profile, no placeholder tells that these are lift motors
        for (const [now, drive] of [[motors(4), 'pusher'], [motors(4), 'nose'], [dirty, 'pusher'], [[], 'nose'], [motors(1), 'twin']]) {
            for (const other of [motors(4), slotsOf(0, 0, 1)]) {
                const s = wizard({ now, drive, other, page: 'build' });
                await assert.rejects(s.ACTIONS['build-next'](), { message: 'OTHER_PROFILE_MOTORS undefined undefined' });
                assert.deepEqual([s.W.page, s.W.backup, s.log], ['build', null, []]);
            }
        }
    });

    test('goes on: rules that fit the build, a build without motor, no motors in the other profile', async () => {
        for (const [now, drive, other] of [[slotsOf(-1, -1, -1, -1, 1), 'pusher', motors(4)], [motors(1), 'nose', motors(4)], [motors(2), 'twin', motors(4)], [motors(4), 'none', motors(4)], [motors(2), 'twin', [{ ...motors(1)[0], roll: 1 }]], [motors(4), 'nose', []], [motors(1), 'twin', []]]) {
            const s = wizard({ now, drive, other, page: 'build' });
            await s.ACTIONS['build-next']();
            assert.notEqual(s.W.page, 'build', `${now.length} ${drive}`);
        }
    });
});

describe('the reboot with the provisional mixer', () => {
    // S1 and S2 share a timer, S3 and S4 too: 4 motors leave S3 and S4 to the servos of a twin
    for (const board of Object.keys(BOARDS)) {
        for (const [now, plan, pads] of [[4, 2, 'S3, S4'], [4, 1, 'S2, S3, S4'], [2, 1, 'S2'], [1, 0, 'S1']]) {
            test(`${board}, ${now} motors to ${plan}: asked, ${pads} named`, () => asks(wizard({ now, plan, board }), `[${PADS}|${pads}]`));
        }
    }

    test('as many motors or more: nothing asked', async () => {
        for (const [now, plan] of [[2, 2], [1, 1], [1, 2], [0, 2], [0, 0]]) {
            const s = wizard({ now, plan });
            assert.doesNotMatch(s.contentReboot(), /Freed|toggle|write-provisional off/, `${now} to ${plan}`);
            await s.ACTIONS['write-provisional']();
            assert.equal(s.log.at(-1), 'reboot');
        }
    });

    test('motors of the other mixer profile keep their outputs: asked all the same, only what goes is named', async () => {
        await asks(wizard({ now: 4, plan: 2, other: motors(4) }), GENERAL);
        assert.doesNotMatch(wizard({ now: 2, plan: 2, other: motors(4), booted: 4 }).contentReboot(), /Freed/);
        assert.match(wizard({ now: 4, plan: 2, other: motors(3) }).contentReboot(), /FreedPads\|S4\]/);
    });

    test('a run continued without the reboot: the FC has the new rules, but the old outputs', async () => {
        const run = { now: 2, plan: 2, backup: motors(4), resumed: true };
        await asks(wizard({ ...run, booted: 4 }), `[${PADS}|S3, S4]`);
        await asks(wizard({ ...run, board: null }), GENERAL);
        // the outputs since the last boot alone say it as well
        await asks(wizard({ now: 2, plan: 2, booted: 4 }), `[${PADS}|S3, S4]`);
    });

    test('an old count that is not known: asked, in general words', async () => {
        await asks(wizard({ now: 2, plan: 2, backup: null, resumed: true }), GENERAL);
        const unread = wizard({ now: 2, plan: 2, other: null });
        inOrder(unread.contentReboot(), GENERAL, 'write-provisional');
        await assert.rejects(unread.ACTIONS['write-provisional'](), { message: 'MOTOR_RULES_UNKNOWN undefined undefined' });
        assert.ok(!unread.log.includes('motors'));
    });

    test('no outputs (SITL), motors on a serial bus: asked in general words, and only with fewer motors', async () => {
        for (const patch of [{ board: null }, { serialBus: true }]) {
            await asks(wizard({ now: 4, plan: 2, ...patch }), GENERAL);
            for (const reported of [true, false]) assert.doesNotMatch(wizard({ now: 2, plan: 2, reported, ...patch }).contentReboot(), /Freed/);
        }
    });

    test('a board that does not tell its outputs: not known, so asked', async () => {
        await asks(wizard({ now: 2, plan: 2, reported: false }), GENERAL);
        await asks(wizard({ now: 4, plan: 2, reported: false }), GENERAL);
    });

    test('with the page\'s own plan: one motor after two or four, also where the other profile has two', async () => {
        await asks(wizard({ now: 2, drive: 'nose' }), `[${PADS}|S2]`);
        await asks(wizard({ now: 4, drive: 'pusher' }), `[${PADS}|S2, S3, S4]`);
        await asks(wizard({ now: 4, drive: 'nose', other: motors(2), backup: motors(1), resumed: true }), `[${PADS}|S3, S4]`);
        for (const [now, drive] of [[1, 'nose'], [2, 'twin'], [1, 'twin'], [0, 'nose']]) assert.doesNotMatch(wizard({ now, drive }).contentReboot(), /Freed/, `${now} to ${drive}`);
    });

    test('a rule left behind an unused slot by a run before: every slot is written, the next start goes on', async () => {
        const s = wizard({ now: [...motors(1), { throttle: 0, roll: 0, pitch: 0, yaw: 0 }, ...motors(1)], booted: 1, drive: 'nose' });
        s.W.safety.prop = true;
        await s.ACTIONS['write-provisional']();
        assert.deepEqual(s.fc.motors.map((r) => r.throttle), [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert.equal(s.W.motorSlots, 12, 'and "Abort and restore" clears them all');
        s.W.page = 'safety';
        await s.ACTIONS.start();
        assert.equal(s.W.page, 'identify');
    });

    test('a tick from before does not carry over: Back, another build, Next', async () => {
        const s = wizard({ now: 4, drive: 'twin', page: 'build' });
        s.W.safety.prop = true;
        s.W.build = { drive: 'nose' };
        await s.ACTIONS['build-next']();
        assert.equal(s.W.page, 'reboot');
        inOrder(s.contentReboot(), `[${PADS}|S2, S3, S4]`, 'write-provisional');
    });

    test('the FC booted with more motors than the rules have now: the reboot page, though nothing else changes', async () => {
        const s = wizard({ now: 1, booted: 2, drive: 'nose', page: 'build' });
        await s.ACTIONS['build-next']();
        assert.equal(s.W.page, 'reboot');
        await asks(s, `[${PADS}|S2]`);
        const same = wizard({ now: 1, drive: 'nose', page: 'build' });
        await same.ACTIONS['build-next']();
        assert.equal(same.W.page, 'safety');
    });

    test('with the output switched on in the same reboot: both texts, one confirmation', async () => {
        const s = wizard({ now: 4, plan: 2, enableOutput: true });
        const html = s.contentReboot();
        assert.match(html, /<warn>\[servoWizardOutputOnReboot\]<\/warn><warn>\[servoWizardServosReboot\]<\/warn><warn>\[servoWizardMotorOutputsFreedPads\|S3, S4\]<\/warn><toggle prop false>/);
        assert.equal(html.split('<toggle').length, 2);
        await assert.rejects(s.ACTIONS['write-provisional'](), { message: '[servoWizardOutputOnReboot]' });
    });
});

test('loading: whether the FC told its outputs is known anew each time', async () => {
    const block = part('    W.outputsReported = false;\n', '\n    }\n');
    const AsyncFunction = (async () => {}).constructor;
    for (const [answers, before] of [[true, false], [false, true]]) {
        const W = { outputsReported: before };
        let flushed = false;
        await new AsyncFunction('W', 'mspCall', 'MSPCodes', 'FC', block)(W, async () => { if (!answers) throw new Error('No answer'); }, {}, { OUTPUT_MAPPING: { flushDirectAssignment: () => { flushed = true; } } });
        assert.deepEqual([W.outputsReported, flushed], [answers, !answers]);
    }
});

test('the named outputs hold every one that changes from motor to servo', () => {
    let changed = 0;
    for (const [board, timers] of Object.entries(BOARDS)) {
        for (let now = 1; now <= 4; now++) for (let plan = 0; plan < now; plan++) for (let servos = 1; servos <= 6; servos++) {
            const before = assign(timers, now, servos).motors;
            const turned = assign(timers, plan, servos).servos.filter((i) => before.includes(i)).map((i) => `S${i + 1}`);
            const named = /FreedPads\|([^\]]*)\]/.exec(wizard({ now, plan, board }).contentReboot())[1].split(', ');
            assert.deepEqual(turned.filter((pad) => !named.includes(pad)), [], `${board} ${now} to ${plan}, ${servos} servos`);
            changed += turned.length;
        }
    }
    assert.ok(changed > 0);
    // by hand: a twin after four motors has its first two servos on S3 and S4; after one motor S2 stays unused
    assert.deepEqual(assign(BOARDS.MATEKF405SE, 2, 3), { motors: [0, 1], servos: [2, 3, 4] });
    assert.deepEqual(assign(BOARDS.SPEEDYBEEF405WING, 1, 3), { motors: [0], servos: [2, 3, 4] });
});

test('the identification: another number of motors than on the FC: the reboot page first, nothing is driven', async () => {
    for (const [now, plan, booted] of [[4, 2, 4], [1, 2, 1], [2, 2, 4]]) {
        const s = wizard({ now, plan, booted, page: 'safety', resumed: true, backup: motors(now) });
        s.W.safety.prop = true; // for the safety page
        await s.ACTIONS.start();
        assert.equal(s.W.page, 'reboot');
        assert.deepEqual(s.log, []);
        if (booted > plan) inOrder(s.contentReboot(), `[${PADS}|S3, S4]`, 'write-provisional');
    }
    const s = wizard({ now: 2, plan: 2, page: 'safety', backup: motors(4), reported: false });
    await s.ACTIONS.start();
    assert.equal(s.W.page, 'identify');
    assert.deepEqual(s.log, ['session', 'run identify']);
});

describe('"Abort and restore"', () => {
    const more = { now: 2, plan: 2, backup: motors(1), provisionalSaved: true };

    test('back to fewer motors: the servos stop at once, the restore and its reboot wait', async () => {
        const s = wizard({ ...more, page: 'identify' });
        s.W.safety.prop = true; // confirmed on the safety page, without a word of the ESC
        await s.abortAndRestore();
        assert.deepEqual(s.log, ['watchdog off', 'run restore', 'servos stop', 'servos back']);
        assert.equal(s.W.page, 'interrupted');
        inOrder(s.contentInterrupted(), `[${PADS}|S2]`, 'abort');
        await assert.rejects(s.abortAndRestore(), { message: `[${PADS}|S2]` });
        assert.ok(!s.log.includes('reboot') && !s.log.includes('restored'));
        s.W.safety.prop = true;
        assert.match(s.contentInterrupted(), /<button abort>/);
        await s.abortAndRestore();
        assert.deepEqual(s.log.slice(-3), ['restored', 'saved', 'reboot']);
    });

    test('on the check page: the pose and the final servo configs and logic conditions go, "Continue" saves none of them', async () => {
        const s = wizard({ ...more, page: 'control' });
        const before = JSON.parse(JSON.stringify({ servo: s.fc.servo, lc: s.fc.lc }));
        s.W.session = null;
        s.W.pose = { posed: true };
        s.W.lcTouched = [1];
        s.fc.servo[0] = { ...s.fc.servo[0], middle: 1900, rate: 0 };
        s.fc.lc[1] = { ...s.fc.lc[1], operandAValue: 77 };
        await s.abortAndRestore();
        assert.deepEqual({ servo: s.fc.servo, lc: s.fc.lc }, before);
        assert.equal(s.W.pose, null);
        assert.match(s.contentInterrupted(), /^<p>\[servoWizardStopped\]/);
        s.W.safety.prop = true; // for the abort, not for the reboot of "Continue"
        await s.ACTIONS.resume();
        assert.equal(s.W.page, 'reboot');
        assert.doesNotMatch(s.contentReboot(), /RebootMissing/, 'the reboot was there, the run was stopped');
        assert.equal(s.W.resumed, true, 'no way back to the build: its backup would be the provisional mixer');
        assert.equal(s.W.safety.prop, false);
        s.W.safety.prop = true;
        await s.ACTIONS['write-provisional']();
        assert.deepEqual(s.fc.saved, before);
    });

    test('servos that do not take the backup: an error, "Continue" is refused as well', async () => {
        for (const spoil of ['servo', 'lc']) {
            const s = wizard({ ...more, page: 'control' });
            s.W.lcTouched = [1];
            // the write is answered, but another value is there
            const keep = spoil === 'servo' ? { ...s.fc.servo[0], middle: 1900 } : { ...s.fc.lc[1], operandAValue: 77 };
            const list = spoil === 'servo' ? 'servo' : 'lc';
            const at = spoil === 'servo' ? 0 : 1;
            let value = s.fc[list];
            Object.defineProperty(s.fc, list, { get: () => value, set: (v) => { value = v; value[at] = keep; } });
            if (spoil === 'lc') Object.defineProperty(value, at, { get: () => keep, set: () => {} });
            await assert.rejects(s.abortAndRestore(), /servoWizardRestoreMismatch/);
            assert.equal(s.W.page, 'interrupted');
            assert.match(s.contentInterrupted(), /<button abort off>/);
            await assert.rejects(s.ACTIONS.resume(), /servoWizardRestoreMismatch/);
            assert.equal(s.W.page, 'interrupted');
        }
    });

    test('a run found on connecting: the page says so', () => {
        const s = wizard({ ...more, resumed: true });
        s.W.provisionalBoot = { uptime: 1, at: 1 };
        assert.match(s.contentReboot(), /RebootMissing/);
        assert.match(wizard({ ...more, page: 'interrupted' }).contentInterrupted(), /^<p>\[servoWizardInterrupted\]/);
    });

    test('a second try after a restore that got no further: the build\'s motor count still counts', () => {
        assert.match(wizard({ ...more, now: 1, booted: 2, page: 'interrupted' }).contentInterrupted(), /FreedPads\|S2\]/);
        assert.match(wizard({ ...more, now: 1, board: null, page: 'interrupted' }).contentInterrupted(), /Freed\]/);
    });

    test('as many motors or more, or no reboot: at once, nothing asked', async () => {
        for (const patch of [{ backup: motors(2) }, { backup: motors(4) }, { provisionalSaved: false }, { backup: null }]) {
            const s = wizard({ ...more, ...patch, page: 'identify' });
            assert.doesNotMatch(s.contentInterrupted(), /Freed|toggle|abort off/);
            await s.abortAndRestore();
            assert.ok(s.log.includes('restored'), JSON.stringify(patch));
            assert.equal(s.log.includes('reboot'), patch.provisionalSaved !== false);
        }
    });

    test('the confirmation on that page frees its button', () => {
        const view = part("'change.servoWizard', '[data-safety]'", '\n    });');
        assert.match(view, /if \(W\.page === 'interrupted'\) \$view\.find\('\[data-action="abort"\]'\)\.toggleClass\('is-disabled', !!abortFrees\(\) && !W\.safety\.prop\);/);
    });

    test('"Saving settings" only for an abort that saves: with the page\'s own abortAsks, not without the tick', () => {
        const saves = (page, prop, freed = 1) => {
            const env = { W: { page, provisionalSaved: true, safety: { prop } }, abortFrees: () => freed };
            return new Function(...Object.keys(env), `${part('const abortAsks = ', ';\n')}${part('const savesAndReboots = ', ';\n')}return savesAndReboots('abort');`)(...Object.values(env));
        };
        assert.deepEqual([saves('interrupted', false), saves('interrupted', true), saves('safety', true), saves('safety', false, null)], [false, true, false, true]);
    });
});
